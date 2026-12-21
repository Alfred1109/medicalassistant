from typing import List, Dict, Any, Optional
from datetime import datetime
import uuid
from motor.motor_asyncio import AsyncIOMotorDatabase
from bson.objectid import ObjectId
import os
import json
import requests

from app.core.config import settings
from app.core.exceptions import AppBaseException, ExternalServiceException
from app.services.agent_catalog import builtin_agents
from app.core.llm import LLMConfigurationError, require_llm_api_key
from app.core.agent_runtime import AGENT_QUERY, PLAN_ANALYSIS
from app.core.llm_transport import complete_text
from app.schemas.agent import AgentCreate, AgentUpdate

class AgentService:
    def __init__(self, db: AsyncIOMotorDatabase):
        self.db = db
        self.collection = db.agents
        
    async def create_agent(self, agent_data: AgentCreate) -> Dict[str, Any]:
        """Create a new agent with specified configuration"""
        agent = agent_data.dict()
        agent["created_at"] = datetime.utcnow()
        agent["updated_at"] = agent["created_at"]
        
        result = await self.collection.insert_one(agent)
        agent["_id"] = str(result.inserted_id)
        
        return agent
        
    async def get_agent_by_id(self, agent_id: str) -> Optional[Dict[str, Any]]:
        """Get agent by ID"""
        if agent_id.startswith("builtin-"):
            return builtin_agents().get(agent_id)
        try:
            agent = await self.collection.find_one({"_id": ObjectId(agent_id)})
            if agent:
                agent["_id"] = str(agent["_id"])
                return agent
        except Exception:
            return None
        return None
        
    async def update_agent(self, agent_id: str, agent_data: AgentUpdate) -> Optional[Dict[str, Any]]:
        """Update an existing agent"""
        try:
            update_data = agent_data.dict(exclude_unset=True)
            update_data["updated_at"] = datetime.utcnow()
            
            result = await self.collection.update_one(
                {"_id": ObjectId(agent_id)},
                {"$set": update_data}
            )
            
            if result.modified_count:
                return await self.get_agent_by_id(agent_id)
        except Exception:
            return None
        return None
        
    async def delete_agent(self, agent_id: str) -> bool:
        """Delete an agent by ID"""
        try:
            result = await self.collection.delete_one({"_id": ObjectId(agent_id)})
            return result.deleted_count > 0
        except Exception:
            return False
            
    async def list_agents(self, skip: int = 0, limit: int = 100) -> List[Dict[str, Any]]:
        """List all agents with pagination"""
        catalog = list(builtin_agents().values())
        agents = catalog[skip:skip + limit]
        if len(agents) == limit:
            return agents
        cursor = self.collection.find().sort("_id", 1).skip(max(0, skip - len(catalog))).limit(limit - len(agents))
        
        async for agent in cursor:
            agent["_id"] = str(agent["_id"])
            agents.append(agent)
            
        return agents
            
    async def add_tool(self, agent_id: str, tool_data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Add a new tool to an existing agent"""
        try:
            agent = await self.get_agent_by_id(agent_id)
            if not agent:
                return None
                
            # Add new tool to the agent's tools list
            result = await self.collection.update_one(
                {"_id": ObjectId(agent_id)},
                {
                    "$push": {"tools": tool_data},
                    "$set": {"updated_at": datetime.utcnow()}
                }
            )
            
            if result.modified_count:
                return await self.get_agent_by_id(agent_id)
        except Exception:
            return None
        return None
        
    async def _history(self, previous_id, scope):
        # Follow explicit parent links, never "last question by this user".
        history = []
        for _ in range(4):
            if not previous_id:
                break
            row = await self.db.agent_interactions.find_one({
                "_id": ObjectId(previous_id), **scope,
            }) if scope["actor_id"] else None
            if not row:
                raise AppBaseException("对话上下文已变更，请开始新对话", 409, "AGENT_CONTEXT_CHANGED")
            history[:0] = [
                {"role": "user", "content": row["query"]},
                {"role": "assistant", "content": row["response"]},
            ]
            previous_id = row.get("previous_id")
        return history

    async def process_query(self, agent_id: str, query_data: Dict[str, Any], *, actor=None):
        require_llm_api_key()
        agent = await self.get_agent_by_id(agent_id)
        if not agent:
            return None
        scope = {
            "agent_id": agent_id, "actor_id": str(getattr(actor, "id", "") or ""),
            "role": getattr(actor, "role", None),
            "organization_id": getattr(actor, "organization_id", None),
            "agent_revision": agent.get("updated_at"),
        }
        query = query_data["query"].strip()
        previous = query_data.get("previous_id")
        history = await self._history(previous, scope)
        messages = [
            {"role": "system", "content": agent.get("system_prompt") or "你是一个医疗康复助手，可以帮助患者回答康复相关的问题。"},
            *history,
            {"role": "user", "content": query},
        ]
        try:
            completion = await AGENT_QUERY.invoke(complete_text, messages, top_p=0.95)
            answer = completion.choices[0].message.content
            if not isinstance(answer, str) or not answer.strip():
                raise ValueError("empty reply")
        except LLMConfigurationError:
            raise
        except Exception:
            raise ExternalServiceException(message="模型未返回有效答复", service_name="llm") from None

        now = datetime.utcnow()
        turn_id = ObjectId()
        await self.db.agent_interactions.insert_one({
            "_id": turn_id, **scope, "previous_id": previous,
            "query": query, "response": answer, "timestamp": now,
        })
        return {
            "response": answer,
            "metadata": {"model": settings.LLM_API_MODEL, "agent_id": agent_id,
                         "turn_id": str(turn_id), "timestamp": now.isoformat()},
        }

    async def generate_agent_parameters(self, config_data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Generate agent parameters configuration using LLM"""
        require_llm_api_key()
        try:
            # 获取配置信息
            agent_type = config_data.get("type", "conversation")
            model = config_data.get("model", "deepseek-v3-241226")
            system_prompt = config_data.get("system_prompt", "你是一个医疗康复助手")
            
            # 构建提示词
            prompt = f"""作为AI参数配置专家，请为以下类型的医疗康复AI助手生成最佳参数配置（JSON格式）。

助手信息:
- 类型: {agent_type}
- 使用模型: {model}
- 系统提示词: "{system_prompt}"

请根据此助手的类型和目的，生成一个合适的参数配置JSON。这些参数将用于控制模型的行为和输出。

常见参数包括:
- temperature: 控制输出的随机性（0.0到1.0）
- top_p: 用于控制输出多样性的概率阈值（0.0到1.0）
- max_tokens: 生成的最大标记数
- presence_penalty: 重复惩罚系数（-2.0到2.0）
- frequency_penalty: 频率惩罚系数（-2.0到2.0）
- 其他可能适用于这种类型助手的特定参数

请根据助手类型提供最佳参数配置:
- 对话助手: 注重流畅自然的对话体验
- 康复指导助手: 强调准确、权威和详细的康复建议
- 评估助手: 重视结构化输出和一致性
- 健康教育助手: 侧重清晰易懂的解释和全面的信息

请仅返回一个有效的JSON对象，不要包含任何其他解释或文本。参数应该适合用于{model}模型。"""

            # 调用LLM
            llm_response = await self._call_llm(prompt)
            
            # 解析JSON
            import json
            import re
            
            # 尝试从响应中提取JSON
            json_match = re.search(r'({.*})', llm_response.replace('\n', ' '), re.DOTALL)
            if json_match:
                json_str = json_match.group(1)
                try:
                    parameters = json.loads(json_str)
                    
                    # 记录生成过程
                    await self.db.llm_generations.insert_one({
                        "type": "agent_parameters",
                        "config_data": config_data,
                        "prompt": prompt,
                        "response": llm_response,
                        "parsed_result": parameters,
                        "timestamp": datetime.utcnow()
                    })
                    
                    return parameters
                except json.JSONDecodeError:
                    # 解析失败必须显式暴露，不得静默返回 None/模拟内容（REH02）
                    raise ExternalServiceException(
                        message=f"LLM返回的参数配置不是有效JSON: {json_str}",
                        service_name="llm",
                    )

            raise ExternalServiceException(
                message=f"无法从LLM响应中提取JSON: {llm_response}",
                service_name="llm",
            )
        except LLMConfigurationError:
            raise
        except ExternalServiceException:
            raise
        except Exception as e:
            print(f"生成代理参数时出错: {str(e)}")
            raise ExternalServiceException(
                message=f"生成代理参数时出错: {str(e)}",
                service_name="llm",
            )
            
    async def generate_rehab_plan(self, patient_data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Generate a rehabilitation plan using LLM"""
        require_llm_api_key()
        try:
            # 构建提示词
            prompt = self._build_rehab_plan_prompt(patient_data)
            
            # 调用LLM
            llm_response = await self._call_llm(prompt)
            
            # 解析LLM响应
            parsed_plan = self._parse_rehab_plan_response(llm_response, patient_data)
            
            # 记录生成过程
            await self.db.llm_generations.insert_one({
                "type": "rehab_plan",
                "patient_data": patient_data,
                "prompt": prompt,
                "response": llm_response,
                "parsed_result": parsed_plan,
                "timestamp": datetime.utcnow()
            })
            
            return parsed_plan
        except LLMConfigurationError:
            raise
        except ExternalServiceException:
            raise
        except Exception as e:
            print(f"Error generating rehab plan: {str(e)}")
            raise ExternalServiceException(
                message=f"LLM生成康复计划失败: {str(e)}",
                service_name="llm",
            )
    
    def _build_rehab_plan_prompt(self, patient_data: Dict[str, Any]) -> str:
        """构建用于生成康复计划的提示词"""
        # 提取基础数据
        condition = patient_data.get("condition", "")
        goal = patient_data.get("goal", "")
        patient_name = patient_data.get("patient_name", "")
        
        # 提取患者历史数据（如果有）
        patient_id = patient_data.get("patient_id", "")
        medical_history = patient_data.get("medical_history", "")
        age = patient_data.get("age", "")
        gender = patient_data.get("gender", "")
        physical_condition = patient_data.get("physical_condition", "")
        
        # 提取患者评估数据（如果有）
        latest_assessment = patient_data.get("latest_assessment", {})
        assessment_text = ""
        if latest_assessment:
            rom_value = self._format_assessment_value(latest_assessment.get('range_of_motion', {}))
            muscle_value = self._format_assessment_value(latest_assessment.get('muscle_strength', {}))
            pain_value = self._format_assessment_value(latest_assessment.get('pain_level', {}))
            func_value = self._format_assessment_value(latest_assessment.get('functional_status', {}))
            assessment_date = latest_assessment.get('date', '')
            
            assessment_text = "\n患者最新评估数据:\n"
            assessment_text += f"- 评估日期: {assessment_date}\n"
            assessment_text += f"- 关节活动度: {rom_value}\n"
            assessment_text += f"- 肌肉力量: {muscle_value}\n"
            assessment_text += f"- 疼痛水平: {pain_value}\n"
            assessment_text += f"- 功能状态: {func_value}\n"
        
        # 构建提示词
        prompt_intro = "作为一名专业的康复医学专家，请为以下患者制定一份详细且个性化的康复计划。请在方案中应用循证医学原则，确保计划的安全性和有效性。\n\n"
        
        patient_info = "患者信息:\n"
        patient_info += f"- 姓名: {patient_name}\n"
        patient_info += f"- 年龄: {age}\n"
        patient_info += f"- 性别: {gender}\n"
        patient_info += f"- 身体状况: {physical_condition}\n"
        patient_info += f"- 病史: {medical_history}\n"
        
        condition_info = "康复需求:\n"
        condition_info += f"- 主要症状/疾病: {condition}\n"
        condition_info += f"- 康复目标: {goal}\n"
        
        # 合并所有部分
        prompt = prompt_intro + patient_info + condition_info + assessment_text
        
        # 添加康复计划要求部分
        plan_requirements = "\n请提供一份完整的康复计划，包括以下内容:\n"
        plan_requirements += "1. 计划名称: 应反映康复方向和主要目标\n"
        plan_requirements += "2. 计划描述: 提供详细的康复目标和预期效果\n"
        plan_requirements += "3. 分阶段计划: 将康复计划分为初始期、进步期和维持期三个阶段\n"
        plan_requirements += "4. 具体的康复运动列表（至少6-8个），每个运动应包括:\n"
        plan_requirements += "   - 运动名称（简洁明了）\n"
        plan_requirements += "   - 详细描述（目的、原理）\n"
        plan_requirements += "   - 针对的身体部位\n"
        plan_requirements += "   - 难度级别（简单/中等/困难）\n"
        plan_requirements += "   - 持续时间（分钟）\n"
        plan_requirements += "   - 重复次数和组数（明确指导）\n"
        plan_requirements += "   - 执行指南（详细步骤说明）\n"
        plan_requirements += "   - 注意事项和技巧\n"
        plan_requirements += "   - 预期益处\n"
        plan_requirements += "   - 可能的调整方案（如何简化或增加难度）\n"
        plan_requirements += "5. 运动进阶建议: 当患者达到特定标准时如何调整运动难度\n"
        plan_requirements += "6. 总体康复周期建议: 并解释为何推荐此周期\n"
        plan_requirements += "7. 进度追踪方法: 如何评估康复效果\n"
        plan_requirements += "8. 预防措施和注意事项: 针对患者特定情况的警示和建议\n"
        
        format_instructions = "\n请以专业的医学术语结合通俗易懂的解释，使计划既专业又易于患者理解和执行。所有建议必须基于循证医学和最新康复指南。\n"
        format_instructions += "\n以JSON格式返回，确保专业性、安全性和个性化。返回格式示例:\n\n"
        
        json_example = "{\n"
        json_example += '  "name": "计划名称",\n'
        json_example += '  "description": "计划详细描述",\n'
        json_example += '  "phases": [\n'
        json_example += '    {\n'
        json_example += '      "name": "初始期",\n'
        json_example += '      "duration": "2周",\n'
        json_example += '      "focus": "适应与基础能力建立",\n'
        json_example += '      "description": "阶段详细描述..."\n'
        json_example += '    },\n'
        json_example += '    {\n'
        json_example += '      "name": "进步期",\n'
        json_example += '      "duration": "4周",\n'
        json_example += '      "focus": "能力提升",\n'
        json_example += '      "description": "阶段详细描述..."\n'
        json_example += '    },\n'
        json_example += '    {\n'
        json_example += '      "name": "维持期",\n'
        json_example += '      "duration": "持续",\n'
        json_example += '      "focus": "功能维持与日常融合",\n'
        json_example += '      "description": "阶段详细描述..."\n'
        json_example += '    }\n'
        json_example += '  ],\n'
        json_example += '  "duration_weeks": 12,\n'
        json_example += '  "frequency": "初始每周3次，进步期每周4-5次",\n'
        json_example += '  "exercises": [\n'
        json_example += '    {\n'
        json_example += '      "name": "运动名称",\n'
        json_example += '      "description": "运动详细描述",\n'
        json_example += '      "body_part": "目标部位",\n'
        json_example += '      "difficulty": "难度级别",\n'
        json_example += '      "duration_minutes": 5,\n'
        json_example += '      "repetitions": 10,\n'
        json_example += '      "sets": 3,\n'
        json_example += '      "instructions": ["步骤1", "步骤2", "步骤3"],\n'
        json_example += '      "precautions": ["注意事项1", "注意事项2"],\n'
        json_example += '      "benefits": ["预期益处1", "预期益处2"],\n'
        json_example += '      "adjustments": {\n'
        json_example += '        "easier": "如何简化",\n'
        json_example += '        "harder": "如何增加难度"\n'
        json_example += '      },\n'
        json_example += '      "progression_criteria": "何时进阶此运动的标准"\n'
        json_example += '    }\n'
        json_example += '  ],\n'
        json_example += '  "progress_tracking": {\n'
        json_example += '    "metrics": ["追踪指标1", "追踪指标2"],\n'
        json_example += '    "methods": ["追踪方法1", "追踪方法2"],\n'
        json_example += '    "milestones": ["里程碑1", "里程碑2"]\n'
        json_example += '  },\n'
        json_example += '  "precautions": ["总体注意事项1", "总体注意事项2"],\n'
        json_example += '  "notes": "其他重要信息和建议"\n'
        json_example += "}"
        
        # 合并完整提示词
        prompt += plan_requirements + format_instructions + json_example
        
        return prompt
    
    def _format_assessment_value(self, assessment_dict: Dict[str, Any]) -> str:
        """将评估数据格式化为文本描述"""
        if not assessment_dict:
            return "无数据"
            
        # 提取主要关键点（最多3个）
        key_points = []
        for key, value in assessment_dict.items():
            if len(key_points) >= 3:
                break
            if isinstance(value, (int, float)):
                key_points.append(f"{key}: {value}")
                
        return ", ".join(key_points) if key_points else "有评估数据"
        
    async def _call_llm(self, prompt: str) -> str:
        """调用LLM API获取响应"""
        require_llm_api_key()
        # 使用华为云方舟平台API
        try:
            
            # 准备系统提示和用户提示
            messages = [
                {"role": "system", "content": "你是一名专业的康复医学专家，负责根据患者信息制定个性化的康复计划。回复必须是JSON格式，不要有任何额外的注释或解释。"},
                {"role": "user", "content": prompt}
            ]
            
            # 调用API
            completion = await PLAN_ANALYSIS.invoke(complete_text, messages)
            
            # 获取响应内容
            response_content = completion.choices[0].message.content
            
            # 日志记录
            print(f"LLM API调用成功，获取到响应")

            return response_content

        except LLMConfigurationError:
            raise
        except Exception as e:
            # LLM 调用失败必须显式暴露，不得返回模拟数据冒充成功（REH02）
            print(f"LLM API调用失败: {str(e)}")
            raise ExternalServiceException(
                message=f"LLM API调用失败: {str(e)}",
                service_name="llm",
            )
        
    def _parse_rehab_plan_response(self, llm_response: str, patient_data: Dict[str, Any]) -> Dict[str, Any]:
        """Parse legacy model output without substituting missing clinical content."""
        try:
            plan = json.loads(llm_response)
            if not isinstance(plan, dict) or not isinstance(plan.get("name"), str) or not plan["name"].strip():
                raise ValueError("missing plan name")
            exercises = plan.get("exercises")
            if not isinstance(exercises, list) or not exercises:
                raise ValueError("missing exercise candidates")
            for exercise in exercises:
                if (not isinstance(exercise, dict) or not isinstance(exercise.get("name"), str)
                        or not exercise["name"].strip()):
                    raise ValueError("invalid exercise candidate")
                # Only clinicians specify dosage in the signed publication workbench.
                for field in ("duration_minutes", "repetitions", "sets", "schedule", "course"):
                    exercise.pop(field, None)
            stamp = datetime.utcnow().isoformat()
            plan.update({key: patient_data.get(key, "") for key in ("patient_id", "patient_name", "condition", "goal")})
            plan["metadata"] = {"generated_by": "llm", "generation_timestamp": stamp,
                                "is_approved": False, "approval_history": [], "version": 1,
                                "last_updated": stamp}
            plan.pop("execution_status", None)
            plan["adjustment_history"] = []
            return plan
        except (TypeError, ValueError) as exc:
            raise ExternalServiceException(message="解析LLM康复计划响应失败", service_name="llm") from exc

    async def generate_assessment_analysis(self, assessment_data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """生成康复评估分析与建议"""
        require_llm_api_key()
        try:
            # 构建提示词
            prompt = self._build_assessment_analysis_prompt(assessment_data)
            
            # 调用LLM
            llm_response = await self._call_llm(prompt)
            
            # 解析LLM响应
            parsed_analysis = self._parse_assessment_analysis_response(llm_response)
            
            # 记录生成过程
            await self.db.llm_generations.insert_one({
                "type": "assessment_analysis",
                "assessment_data": assessment_data,
                "prompt": prompt,
                "response": llm_response,
                "parsed_result": parsed_analysis,
                "timestamp": datetime.utcnow()
            })
            
            return parsed_analysis
        except LLMConfigurationError:
            raise
        except ExternalServiceException:
            raise
        except Exception as e:
            print(f"Error generating assessment analysis: {str(e)}")
            raise ExternalServiceException(
                message=f"LLM生成评估分析失败: {str(e)}",
                service_name="llm",
            )
    
    def _build_assessment_analysis_prompt(self, assessment_data: Dict[str, Any]) -> str:
        """构建用于生成康复评估分析的提示词"""
        current = assessment_data.get("current_assessment", {})
        previous = assessment_data.get("previous_assessment", {})
        differences = assessment_data.get("differences", {})
        
        # 提取患者基本信息
        patient_id = assessment_data.get("patient_id", "unknown")
        
        # 提取评估日期
        current_date = current.get("created_at", "unknown date")
        if isinstance(current_date, datetime):
            current_date = current_date.strftime("%Y-%m-%d")
            
        previous_date = "无" if not previous else previous.get("created_at", "unknown date")
        if isinstance(previous_date, datetime):
            previous_date = previous_date.strftime("%Y-%m-%d")
        
        # 提取当前评分
        current_scores = current.get("scores", {})
        overall_score = current_scores.get("overall", 0)
        
        # 提取差异数据
        score_diff = differences.get("scores", {}) if previous else {"overall": 0, "percent_change": 0}
        
        # 构建提示词
        prompt = f"""作为一名专业的康复医学专家，请分析以下康复评估结果，并提供专业的解释和建议。

患者信息：
- 患者ID: {patient_id}
- 当前评估日期: {current_date}
- 上次评估日期: {previous_date}

评估得分：
- 总体评分: {overall_score}/100
- 与上次相比变化: {score_diff.get("overall", 0)} 分 ({score_diff.get("percent_change", 0):.1f}%)

详细评估数据：
"""
        
        # 添加关节活动度数据
        if "range_of_motion" in current:
            prompt += "关节活动度:\n"
            for joint, value in current["range_of_motion"].items():
                diff_text = ""
                if previous and "range_of_motion" in previous and joint in previous["range_of_motion"]:
                    diff = value - previous["range_of_motion"][joint]
                    diff_text = f"(变化: {diff:+.1f})"
                prompt += f"- {joint}: {value} {diff_text}\n"
            
        # 添加肌肉力量数据
        if "muscle_strength" in current:
            prompt += "\n肌肉力量(0-5分):\n"
            for muscle, value in current["muscle_strength"].items():
                diff_text = ""
                if previous and "muscle_strength" in previous and muscle in previous["muscle_strength"]:
                    diff = value - previous["muscle_strength"][muscle]
                    diff_text = f"(变化: {diff:+.1f})"
                prompt += f"- {muscle}: {value} {diff_text}\n"
            
        # 添加疼痛水平数据
        if "pain_level" in current:
            prompt += "\n疼痛水平(0-10分, 0为无痛):\n"
            for location, value in current["pain_level"].items():
                diff_text = ""
                if previous and "pain_level" in previous and location in previous["pain_level"]:
                    diff = value - previous["pain_level"][location]
                    trend = "减轻" if diff < 0 else "加重" if diff > 0 else "不变"
                    diff_text = f"(变化: {diff:+.1f}, {trend})"
                prompt += f"- {location}: {value} {diff_text}\n"
            
        # 添加功能状态数据
        if "functional_status" in current:
            prompt += "\n功能状态(0-100分):\n"
            for function, value in current["functional_status"].items():
                diff_text = ""
                if previous and "functional_status" in previous and function in previous["functional_status"]:
                    diff = value - previous["functional_status"][function]
                    diff_text = f"(变化: {diff:+.1f})"
                prompt += f"- {function}: {value} {diff_text}\n"
        
        # 添加备注
        if "notes" in current:
            prompt += f"\n评估备注:\n{current['notes']}\n"
        
        prompt += """
请提供以下内容:
1. 评估结果总体解释 - 简要解释患者当前康复状态
2. 进展分析 - 与上次评估相比的进展或退步情况，重点关注变化明显的指标
3. 康复建议 - 针对评估结果提出3-5条具体的康复建议
4. 注意事项 - 患者需要注意的问题或潜在风险
5. 预期目标 - 下一阶段的合理康复目标

以JSON格式返回，结构如下:
{
  "summary": "总体评估解释",
  "progress_analysis": "进展分析",
  "recommendations": ["建议1", "建议2", "建议3", ...],
  "precautions": ["注意事项1", "注意事项2", ...],
  "next_goals": ["目标1", "目标2", ...]
}
"""
        return prompt
    
    def _parse_assessment_analysis_response(self, llm_response: str) -> Dict[str, Any]:
        """解析LLM对康复评估分析的响应"""
        try:
            # 解析JSON响应
            analysis_data = json.loads(llm_response)
            
            # 确保所有必要字段都存在
            required_fields = ["summary", "progress_analysis", "recommendations", "precautions", "next_goals"]
            for field in required_fields:
                if field not in analysis_data:
                    analysis_data[field] = []
                    if field in ["summary", "progress_analysis"]:
                        analysis_data[field] = "无数据"
            
            # 添加元数据
            analysis_data["metadata"] = {
                "generated_by": "llm",
                "generation_timestamp": datetime.utcnow().isoformat()
            }
            
            return analysis_data
        except Exception as e:
            # 解析失败必须显式暴露，不得返回兜底分析内容冒充真实生成结果（REH02）
            raise ExternalServiceException(
                message=f"解析LLM评估分析响应失败: {str(e)}",
                service_name="llm",
            )
