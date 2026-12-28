import { menuPathFor } from '../../config/appRoutes';

// These are also the targets for bookmarks to the former clinical workspace.
export const fileSections = [
  { tab:'intake', zh:'入组资料', en:'Care intake', terms:'入组' },
  { tab:'reports', zh:'检查报告', en:'Test reports', terms:'上传 检验 化验 审核' },
  { tab:'voice', zh:'语音资料', en:'Voice notes', terms:'录音 补充资料' },
  { tab:'indicators', zh:'检查指标对照', en:'Test comparisons', terms:'下载' },
  { tab:'scope', zh:'项目与授权', en:'Project access', terms:'项目范围' },
  { tab:'portrait', zh:'病例记录', en:'Case records', terms:'病例' },
] as const;

export function patientFileSection(tab: string | null) {
  return fileSections.find(item => item.tab === tab) ?? fileSections[0];
}

export function patientFile(tab: typeof fileSections[number]['tab']) {
  return menuPathFor('patient.clinical') + (tab === 'intake' ? '' : '?tab=' + tab);
}
