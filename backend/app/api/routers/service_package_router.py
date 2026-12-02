"""Institutional service package enrollment without financial operations."""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Response

from app.core.auth import get_current_active_user
from app.db.mongodb import get_database
from app.schemas.service_packages import PackageDefinition, PackageGrant, PackageRevoke
from app.services import service_package_service as packages


def _private(response: Response):
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(tags=["service-packages"], dependencies=[Depends(_private)])
OrganizationId = Annotated[str, Path(pattern=r"^[a-f0-9]{24}$")]
GrantId = Annotated[str, Path(pattern=r"^[a-f0-9]{64}$")]
ROOT = "/admin/service-packages/organizations"


@router.get(ROOT)
async def organizations(actor=Depends(get_current_active_user), db=Depends(get_database)):
    return {"items": await packages.organizations(db, actor)}


@router.get(ROOT + "/{organization_id}/definitions")
async def definitions(organization_id: OrganizationId, actor=Depends(get_current_active_user), db=Depends(get_database)):
    return {"items": await packages.definitions(db, actor, organization_id)}


@router.post(ROOT + "/{organization_id}/definitions", status_code=201)
async def approve_definition(organization_id: OrganizationId, payload: PackageDefinition,
                             actor=Depends(get_current_active_user), db=Depends(get_database)):
    return await packages.approve_definition(db, actor, organization_id, payload)


@router.get(ROOT + "/{organization_id}/grants")
async def grants(organization_id: OrganizationId, patient_id: Annotated[str, Query(min_length=1, max_length=128)],
                 actor=Depends(get_current_active_user), db=Depends(get_database)):
    return await packages.admin_grants(db, actor, organization_id, patient_id)


@router.post(ROOT + "/{organization_id}/grants", status_code=201)
async def grant_package(organization_id: OrganizationId, payload: PackageGrant,
                        actor=Depends(get_current_active_user), db=Depends(get_database)):
    return await packages.grant_package(db, actor, organization_id, payload)


@router.post(ROOT + "/{organization_id}/grants/{grant_id}/revoke")
async def revoke_package(organization_id: OrganizationId, grant_id: GrantId, payload: PackageRevoke,
                         actor=Depends(get_current_active_user), db=Depends(get_database)):
    return await packages.revoke_package(db, actor, organization_id, grant_id, payload)


@router.get("/patients/service-packages")
async def my_grants(actor=Depends(get_current_active_user), db=Depends(get_database)):
    return await packages.my_grants(db, actor)
