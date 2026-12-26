from pydantic import BaseModel, Field, ConfigDict
from typing import Optional, List, Dict, Any
from datetime import datetime
from app.schemas.base import PydanticConfig
from app.schemas.rehab_plan_structure import PrescriptionItemEdit

class ExerciseBase(BaseModel):
    name: str
    description: str
    body_part: str
    difficulty: str = Field(..., description="Easy, Medium, Hard")
    duration_minutes: int
    repetitions: Optional[int] = None
    sets: Optional[int] = None
    instructions: List[str]
    contraindications: Optional[List[str]] = []
    benefits: Optional[List[str]] = []
    video_url: Optional[str] = None
    image_url: Optional[str] = None
    metadata: Optional[Dict[str, Any]] = {}
    
class ExerciseCreate(ExerciseBase):
    pass
    
class ExerciseUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    body_part: Optional[str] = None
    difficulty: Optional[str] = None
    duration_minutes: Optional[int] = None
    repetitions: Optional[int] = None
    sets: Optional[int] = None
    instructions: Optional[List[str]] = None
    contraindications: Optional[List[str]] = None
    benefits: Optional[List[str]] = None
    video_url: Optional[str] = None
    image_url: Optional[str] = None
    metadata: Optional[Dict[str, Any]] = None
    
class ExerciseResponse(ExerciseBase):
    id: str = Field(..., alias="_id")
    created_at: datetime
    updated_at: datetime
    
    class Config(PydanticConfig):
        pass
        
class RehabPlanBase(BaseModel):
    name: str
    description: str
    patient_id: str
    practitioner_id: Optional[str] = None
    start_date: datetime
    end_date: Optional[datetime] = None
    condition: Optional[str] = None
    goal: str
    frequency: Optional[str] = None
    exercises: List[Dict[str, Any]] = []  # 方案运动内容；执行反馈由患者自报记录
    notes: Optional[str] = None
    status: str = Field(default="active", description="active, completed, cancelled")
    metadata: Optional[Dict[str, Any]] = {}
    
class RehabPlanCreate(RehabPlanBase):
    pass
    
class RehabPlanUpdate(BaseModel):
    expected_content_revision: Optional[int] = Field(default=None, ge=0, strict=True)
    name: Optional[str] = None
    description: Optional[str] = None
    practitioner_id: Optional[str] = None
    end_date: Optional[datetime] = None
    condition: Optional[str] = None
    goal: Optional[str] = None
    frequency: Optional[str] = None
    exercises: Optional[List[Dict[str, Any]]] = None
    notes: Optional[str] = None
    status: Optional[str] = None
    metadata: Optional[Dict[str, Any]] = None


class GeneratedPlanEdits(BaseModel):
    """审核页可修改的内容；身份、状态和审核证据只能由服务写入。

    exercises 使用处方项白名单模型（extra=forbid）：嵌套结构内的 `_id`、
    patient_id、status 等字段一律 422 拒绝，不再作为裸字典透传进入 `$set`
    （核查文档 :23 缺陷的收尾修复）。
    """
    model_config = ConfigDict(extra="forbid")
    name: Optional[str] = None
    description: Optional[str] = None
    duration_weeks: Optional[int] = None
    frequency: Optional[str] = None
    exercises: Optional[List[PrescriptionItemEdit]] = None
    notes: Optional[str] = None


class GeneratedPlanApprovalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    modifications: GeneratedPlanEdits = Field(default_factory=GeneratedPlanEdits)
    expected_updated_at: Optional[datetime] = None
    expected_revision: Optional[int] = Field(default=None, ge=0, strict=True)
    
class RehabPlanResponse(RehabPlanBase):
    id: str = Field(..., alias="_id")
    created_at: datetime
    updated_at: datetime
    
    class Config(PydanticConfig):
        pass
        
class ProgressUpdate(BaseModel):
    plan_id: str
    exercise_id: str
    date: datetime
    completed: bool
    pain_level: Optional[int] = None
    difficulty_level: Optional[int] = None
    notes: Optional[str] = None
    
class AssessmentBase(BaseModel):
    """康复评估基础模型"""
    patient_id: str
    plan_id: Optional[str] = None
    practitioner_id: Optional[str] = None
    assessment_type: str = Field(..., description="initial, follow_up, discharge")
    range_of_motion: Optional[Dict[str, float]] = Field(default_factory=dict)
    muscle_strength: Optional[Dict[str, float]] = Field(default_factory=dict)
    pain_level: Optional[Dict[str, int]] = Field(default_factory=dict)
    functional_status: Optional[Dict[str, float]] = Field(default_factory=dict)
    notes: Optional[str] = None
    
class AssessmentCreate(AssessmentBase):
    """创建新的康复评估"""
    pass
    
class AssessmentUpdate(BaseModel):
    """更新康复评估信息"""
    practitioner_id: Optional[str] = None
    assessment_type: Optional[str] = None
    range_of_motion: Optional[Dict[str, float]] = None
    muscle_strength: Optional[Dict[str, float]] = None
    pain_level: Optional[Dict[str, int]] = None
    functional_status: Optional[Dict[str, float]] = None
    notes: Optional[str] = None
    
class AssessmentResponse(AssessmentBase):
    """康复评估响应模型"""
    id: str = Field(..., alias="_id")
    created_at: datetime
    updated_at: datetime
    scores: Dict[str, float]  # 自动计算的评估得分
    ai_analysis: Optional[Dict[str, Any]] = None  # AI生成的评估分析
    
    class Config(PydanticConfig):
        pass
