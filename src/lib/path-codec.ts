// 中文路径编码工具
// GitHub Contents API：URL 路径段需 encodeURIComponent，JSON body 的 path 字段用原始 UTF-8

/** 将仓库内路径编码为 URL 安全的路径段（保留 / 分隔符） */
export function encodePath(path: string): string {
  return path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

/**
 * 将英文标题转为规范的小驼峰（camelCase）文件名（不含 .html 后缀）。
 * - 去除后缀 .html / .htm 与撇号（No One's Watch → NoOnesWatch）
 * - 按空格、连字符、下划线、点号等非字母数字分词
 * - 保留单词内既有的驼峰大小写（如 SlyWrite → SlyWrite），全大写缩写词（≥2 纯大写字母）规范为首字母大写/首词全小写
 */
export function toCamelCaseFileSlug(raw: string): string {
  const stripped = (raw || '')
    .trim()
    .replace(/\.html?$/i, '')
    .replace(/['’`]/g, '');
  const tokens = stripped.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  if (!tokens.length) return '';
  return tokens
    .map((tok, idx) => {
      const isAllCaps = /^[A-Z]{2,}$/.test(tok);
      if (idx === 0) {
        if (isAllCaps) return tok.toLowerCase();
        return tok.charAt(0).toLowerCase() + tok.slice(1);
      }
      if (isAllCaps) {
        return tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase();
      }
      return tok.charAt(0).toUpperCase() + tok.slice(1);
    })
    .join('');
}
