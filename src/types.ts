// 牧羊人图书馆 App - 共享类型定义

/** 撰写条目类型：文章（library/ 下的文章页，含新闻）/ 知识词条（knowledge-hall/ 下的词条页）
 * 词条是文章的一种：两者共用同一份表单（ArticleFormData）、同一个撰写页与同一套草稿体系，
 * 由 entryType 决定编辑器工具栏预设、元数据区块、生成模板与发布路径
 * （旧稿里的 kind='news' 标记只是 Draft 的兼容字段，不再是独立类型） */
export type EntryType = 'article' | 'knowledge';

/** 文章性质（录音/手写/信息/实验性），区别于文章分类（library/ 下目录） */
export type ArticleType = '录音文章' | '手写文章' | '信息文章' | '实验性文章';

/** 知识馆分类（现象 / 可回忆知识 / 可追溯知识） */
export type KnowledgeCategory = 'phenomenon' | 'recallable' | 'traceable';

/** 旧版知识词条表单形状（并入统一表单之前保存的草稿用；新代码一律使用 ArticleFormData + entryType） */
export interface KnowledgeEntryFormData {
  /** 词条标题（中文，页面显示） */
  title: string;
  /** 英文标题：作为文件名使用 */
  titleEn: string;
  /** 知识馆分类 */
  category: KnowledgeCategory;
  /** 近义词 / 别称 */
  aliases: string;
  /** 创建日期 YYYY-MM-DD */
  createDate: string;
  /** 正文 Markdown（概述 / 详细说明 / 历史 分节） */
  bodyMarkdown: string;
}

/** 内置文章属性标签（此外支持用户自定义标签；无标签时页面显示"无"字，不占用标签） */
export type ArticleTagName = '新闻' | '小说' | '包含AI' | '有删减';

/** 新闻形态（文章在新闻板块展示时的形态） */
export type NewsKind = 'text' | 'poster';

export interface ArticleFormData {
  /** 条目类型：文章（默认）/ 知识词条。旧草稿无此字段时由 Draft.kind 推导（见 drafts-store） */
  entryType: EntryType;
  title: string;
  /** 英文标题：作为文件名使用（兼容性更好） */
  titleEn: string;
  /** 文章唯一标识符（[0-9a-z]，首次生成后固定，按 {slug}-{articleId}.html 区分同标题文章） */
  articleId?: string;
  author: string;
  createDate: string; // YYYY/MM/DD/HH/mm
  publishDate?: string; // YYYY/MM/DD/HH/mm（与创建日期同级，自动获取最后编辑时间，上传时记录最终时间）
  lastModified?: string; // YYYY/MM/DD/HH/mm（最后改动时间戳，首次发布等于 publishDate，后续编辑保存时刷新）
  articleType: ArticleType;
  /** 标签（内置 + 自定义；「无」为特殊占位，选择后清空其他） */
  tags: string[];
  recordingDuration?: string; // 仅录音文章
  bodyMarkdown: string;
  footerNote?: string;
  /** 脚注列表，正文中 [n] 上标引用对应第 n 条 */
  footnotes: string[];
  includeMathJax: boolean;
  /** 文章分类（library/ 下目录的 key，见 src/lib/article-sync.ts 的 ARTICLE_CATEGORIES） */
  category: string;
  /** 词条近义词 / 别称（仅 entryType==='knowledge'） */
  aliases: string;
  /** 知识馆分类（仅 entryType==='knowledge'；与文章分类 category 各自独立） */
  knowledgeCategory: KnowledgeCategory;
  /** 关联词条（仅 entryType==='knowledge'）：每行一条 `标题|站内相对路径.html|关系说明（可选）`，
   * 生成 #section-related 的手工条目（排在自动提取的站内链接之前）；留空则完全由正文内部链接汇总 */
  relatedEntries: string;
  /** 是否在新闻板块展示（合并文章/新闻撰写：新闻仅是多一个展示选项 + 新闻标签） */
  isNews: boolean;
  /** 隐藏文章：不同步 library.html 与新闻等公开列表，仅加入站内搜索数据（只能通过查找按钮找到） */
  hidden: boolean;
  /** 预览上线（预上传）：静默上传至 library/prelaunch/，不进新闻与主列表，仅展示在预上传子页面，可继续撰写或确认上线 */
  prelaunch?: boolean;
}

export interface RepoContentItem {
  name: string;
  path: string;
  sha: string;
  size: number;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  download_url?: string | null;
}

export interface TreeItem {
  path: string;
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string | null;
  size?: number;
}

export interface TreeCreateItem {
  path: string;
  mode: '100644' | '100755' | '040000' | '160000' | '120000';
  type: 'blob' | 'tree' | 'commit';
  content?: string; // 原始 UTF-8 文本（GitHub 会自动处理）
  sha?: string | null;
}

export interface UploadResult {
  success: boolean;
  path?: string;
  commitSha?: string;
  error?: string;
}

export interface ValidationResult {
  valid: boolean;
  missing: string[];
  warnings: string[];
}
