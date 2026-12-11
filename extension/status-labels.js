export const STATUS_LABELS={
  archived:'新下载并归档',classified:'已重新归类',identical:'已有相同内容',known:'已有',relinked:'已识别改名或移动',
  local_edit:'本地有修改',download_error:'下载或归档失败',item_error:'条目核对失败',
  download:'计划下载',verify_candidate:'需核对已有文件',size_ask:'超限待确认',
  unknown_size_ask:'大小未知待确认',date_ask:'日期未知待确认',missing_ask:'本地缺失待确认',
  classification_ask:'分类待确认',excluded:'按规则跳过',outside_range:'不在日期范围',
  excluded_format:'格式已排除',excluded_after_download:'原文件分类与筛选不符，未归档',size_skip:'按大小跳过',unknown_size_skip:'大小未知，已跳过',
  date_skip:'日期未知，已跳过',missing_skip:'本地缺失，已跳过',course_path_missing:'找不到课程目录',
  course_unconfirmed:'课程规则尚未确认',course_disabled:'课程已停用',local_conflict:'本地文件匹配有歧义'
};

export const itemStatus=item=>item.change==='new_version'?'归档新版':STATUS_LABELS[item.status]||item.status;
