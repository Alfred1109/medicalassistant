"""
异常处理模块
提供统一的应用程序异常类和处理机制
"""
from typing import Optional, Any, Dict, List
from fastapi import HTTPException, status

# 基础异常类
class AppBaseException(Exception):
    """应用基础异常类"""
    def __init__(
        self, 
        message: str = "应用程序发生错误", 
        status_code: int = status.HTTP_500_INTERNAL_SERVER_ERROR,
        error_code: str = "INTERNAL_ERROR",
        details: Optional[Dict[str, Any]] = None
    ):
        self.message = message
        self.status_code = status_code
        self.error_code = error_code
        self.details = details or {}
        super().__init__(self.message)

    def to_dict(self) -> Dict[str, Any]:
        """将异常转换为字典表示"""
        result = {
            "error": self.error_code,
            "message": self.message,
        }
        if self.details:
            result["details"] = self.details
        return result
    
    def to_http_exception(self) -> HTTPException:
        """将应用异常转换为FastAPI的HTTPException"""
        return HTTPException(
            status_code=self.status_code,
            detail=self.to_dict()
        )


# 第三方服务异常
class ExternalServiceException(AppBaseException):
    """外部服务调用异常"""
    def __init__(
        self, 
        message: str = "外部服务调用失败", 
        service_name: Optional[str] = None,
        details: Optional[Dict[str, Any]] = None
    ):
        error_details = details or {}
        if service_name:
            error_details["service_name"] = service_name
            
        super().__init__(
            message=message,
            error_code="EXTERNAL_SERVICE_ERROR",
            details=error_details
        ) 