export type CodeLanguage =
  | 'plain'
  | 'markdown'
  | 'json'
  | 'csv'
  | 'xml'
  | 'html'
  | 'css'
  | 'javascript'
  | 'typescript'
  | 'kotlin'
  | 'java'
  | 'python'
  | 'sql'
  | 'bash'
  | 'yaml';

export type CodeTokenKind =
  | 'plain'
  | 'keyword'
  | 'type'
  | 'string'
  | 'number'
  | 'comment'
  | 'operator'
  | 'tag'
  | 'attr'
  | 'key';

export interface CodeToken {
  kind: CodeTokenKind;
  text: string;
}

const TEXT_CODE_EXTENSIONS = new Set([
  'txt',
  'text',
  'md',
  'markdown',
  'json',
  'jsonc',
  'csv',
  'tsv',
  'xml',
  'svg',
  'html',
  'htm',
  'xhtml',
  'css',
  'scss',
  'less',
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'mts',
  'cts',
  'tsx',
  'kt',
  'kts',
  'java',
  'py',
  'pyw',
  'sql',
  'sh',
  'bash',
  'zsh',
  'yaml',
  'yml',
  'toml',
  'ini',
  'conf',
  'cfg',
  'env',
  'log',
  'gitignore',
  'gitattributes',
  'properties',
  'gradle',
  'go',
  'rs',
  'c',
  'h',
  'cpp',
  'hpp',
  'cs',
  'swift',
  'rb',
  'php',
  'rtf',
]);

export function getFileExtension(fileName: string): string {
  const base = fileName.trim().toLowerCase();
  if (!base) return '';
  if (base === '.env' || base === '.gitignore' || base === '.gitattributes') {
    return base.slice(1);
  }
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx === base.length - 1) return '';
  return base.slice(idx + 1);
}

export function isTextOrCodeFile(fileName: string, mimeType = ''): boolean {
  const ext = getFileExtension(fileName);
  if (ext && TEXT_CODE_EXTENSIONS.has(ext)) return true;
  const mime = (mimeType || '').toLowerCase();
  return (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/javascript' ||
    mime === 'application/typescript' ||
    mime === 'application/x-sh' ||
    mime === 'image/svg+xml'
  );
}

export function detectCodeLanguage(fileName: string, mimeType = ''): CodeLanguage {
  const ext = getFileExtension(fileName);
  const mime = (mimeType || '').toLowerCase();

  if (ext === 'md' || ext === 'markdown' || mime === 'text/markdown') return 'markdown';
  if (ext === 'json' || ext === 'jsonc' || mime === 'application/json') return 'json';
  if (ext === 'csv' || ext === 'tsv' || mime === 'text/csv') return 'csv';
  if (ext === 'xml' || ext === 'svg' || mime === 'application/xml' || mime === 'image/svg+xml') {
    return 'xml';
  }
  if (ext === 'html' || ext === 'htm' || ext === 'xhtml' || mime === 'text/html') return 'html';
  if (ext === 'css' || ext === 'scss' || ext === 'less' || mime === 'text/css') return 'css';
  if (ext === 'js' || ext === 'mjs' || ext === 'cjs' || ext === 'jsx' || mime === 'application/javascript') {
    return 'javascript';
  }
  if (ext === 'ts' || ext === 'mts' || ext === 'cts' || ext === 'tsx') return 'typescript';
  if (ext === 'kt' || ext === 'kts') return 'kotlin';
  if (ext === 'java') return 'java';
  if (ext === 'py' || ext === 'pyw') return 'python';
  if (ext === 'sql') return 'sql';
  if (ext === 'sh' || ext === 'bash' || ext === 'zsh') return 'bash';
  if (ext === 'yaml' || ext === 'yml' || ext === 'toml' || ext === 'ini' || ext === 'properties' || ext === 'env') {
    return 'yaml';
  }
  return 'plain';
}

export function formatLanguageDisplayName(lang: CodeLanguage, fileName: string): string {
  const ext = getFileExtension(fileName).toUpperCase();
  switch (lang) {
    case 'markdown':
      return 'Markdown';
    case 'json':
      return 'JSON';
    case 'csv':
      return ext === 'TSV' ? 'TSV' : 'CSV';
    case 'xml':
      return ext === 'SVG' ? 'SVG (Source)' : 'XML';
    case 'html':
      return 'HTML (Source)';
    case 'css':
      return ext || 'CSS';
    case 'javascript':
      return ext === 'JSX' ? 'JSX' : 'JavaScript';
    case 'typescript':
      return ext === 'TSX' ? 'TSX' : 'TypeScript';
    case 'kotlin':
      return 'Kotlin';
    case 'java':
      return 'Java';
    case 'python':
      return 'Python';
    case 'sql':
      return 'SQL';
    case 'bash':
      return 'Shell';
    case 'yaml':
      return ext || 'YAML';
    default:
      return ext || 'Text';
  }
}

const KEYWORDS: Record<CodeLanguage, Set<string>> = {
  plain: new Set(),
  markdown: new Set(),
  json: new Set(['true', 'false', 'null']),
  csv: new Set(),
  xml: new Set(),
  html: new Set(),
  css: new Set(['important', 'media', 'import', 'keyframes', 'from', 'to', 'var', 'calc']),
  javascript: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete',
    'do', 'else', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import',
    'in', 'instanceof', 'let', 'new', 'null', 'return', 'static', 'super', 'switch', 'this',
    'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while', 'yield', 'from', 'as',
  ]),
  typescript: new Set([
    'abstract', 'any', 'as', 'async', 'await', 'boolean', 'break', 'case', 'catch', 'class',
    'const', 'continue', 'declare', 'default', 'delete', 'do', 'else', 'enum', 'export',
    'extends', 'false', 'finally', 'for', 'from', 'function', 'if', 'implements', 'import',
    'in', 'infer', 'instanceof', 'interface', 'is', 'keyof', 'let', 'namespace', 'never', 'new',
    'null', 'number', 'object', 'private', 'protected', 'public', 'readonly', 'return', 'static',
    'string', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined',
    'unknown', 'var', 'void', 'while',
  ]),
  kotlin: new Set([
    'abstract', 'actual', 'annotation', 'as', 'break', 'by', 'catch', 'class', 'companion',
    'const', 'constructor', 'continue', 'crossinline', 'data', 'do', 'else', 'enum', 'expect',
    'false', 'final', 'finally', 'for', 'fun', 'if', 'import', 'in', 'infix', 'init', 'inline',
    'inner', 'interface', 'internal', 'is', 'lateinit', 'noinline', 'null', 'object', 'open',
    'operator', 'out', 'override', 'package', 'private', 'protected', 'public', 'reified',
    'return', 'sealed', 'super', 'suspend', 'tailrec', 'this', 'throw', 'true', 'try', 'typealias',
    'val', 'var', 'vararg', 'when', 'where', 'while',
  ]),
  java: new Set([
    'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const',
    'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'false', 'final', 'finally',
    'float', 'for', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long',
    'native', 'new', 'null', 'package', 'private', 'protected', 'public', 'return', 'short',
    'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws',
    'transient', 'true', 'try', 'var', 'void', 'volatile', 'while',
  ]),
  python: new Set([
    'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class',
    'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global',
    'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
    'try', 'while', 'with', 'yield', 'self',
  ]),
  sql: new Set([
    'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE',
    'TABLE', 'ALTER', 'DROP', 'INDEX', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ON', 'AS', 'AND', 'OR',
    'NOT', 'NULL', 'TRUE', 'FALSE', 'ORDER', 'BY', 'GROUP', 'HAVING', 'LIMIT', 'OFFSET', 'UNION',
    'PRIMARY', 'KEY', 'REFERENCES', 'CASCADE', 'DEFAULT', 'EXISTS', 'IF', 'BEGIN', 'END',
    'select', 'from', 'where', 'insert', 'into', 'values', 'update', 'set', 'delete', 'create',
    'table', 'alter', 'drop', 'index', 'join', 'left', 'right', 'inner', 'on', 'as', 'and', 'or',
    'not', 'null', 'true', 'false', 'order', 'by', 'group', 'having', 'limit', 'offset',
  ]),
  bash: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'case', 'esac',
    'function', 'return', 'exit', 'export', 'local', 'readonly', 'echo', 'true', 'false',
  ]),
  yaml: new Set(['true', 'false', 'null', 'yes', 'no']),
};

/**
 * Strips potentially harmful control characters (except \t, \n, \r) so preview text is strictly inert.
 */
export function sanitizePreviewText(raw: string): string {
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

/**
 * Pure React-safe line tokenizer (no HTML generation, no eval).
 * Every returned token text is rendered solely inside React text nodes.
 */
export function tokenizeCodeLine(line: string, lang: CodeLanguage): CodeToken[] {
  if (!line) return [{ kind: 'plain', text: '' }];
  if (lang === 'plain' || lang === 'csv') {
    return [{ kind: 'plain', text: line }];
  }

  if (lang === 'markdown') {
    if (/^\s*#{1,6}\s/.test(line)) {
      return [{ kind: 'keyword', text: line }];
    }
    if (/^\s*(?:```|~~~)/.test(line)) {
      return [{ kind: 'comment', text: line }];
    }
    if (/^\s*(?:>|-|\*|\d+\.)\s/.test(line)) {
      const m = /^(\s*(?:>|-|\*|\d+\.)\s)(.*)$/.exec(line);
      if (m) {
        return [
          { kind: 'operator', text: m[1] },
          { kind: 'plain', text: m[2] },
        ];
      }
    }
    return [{ kind: 'plain', text: line }];
  }

  if (lang === 'html' || lang === 'xml') {
    const tokens: CodeToken[] = [];
    let i = 0;
    while (i < line.length) {
      if (line.startsWith('<!--', i)) {
        const end = line.indexOf('-->', i + 4);
        const slice = end >= 0 ? line.slice(i, end + 3) : line.slice(i);
        tokens.push({ kind: 'comment', text: slice });
        i += slice.length;
        continue;
      }
      if (line[i] === '<') {
        const close = line.indexOf('>', i);
        const tagSlice = close >= 0 ? line.slice(i, close + 1) : line.slice(i);
        tokens.push({ kind: 'tag', text: tagSlice });
        i += tagSlice.length;
        continue;
      }
      const next = line.indexOf('<', i);
      const plainSlice = next >= 0 ? line.slice(i, next) : line.slice(i);
      tokens.push({ kind: 'plain', text: plainSlice });
      i += plainSlice.length;
    }
    return tokens;
  }

  const tokens: CodeToken[] = [];
  const kwSet = KEYWORDS[lang];
  const hashComments = lang === 'python' || lang === 'bash' || lang === 'yaml';
  const slashComments =
    lang === 'javascript' ||
    lang === 'typescript' ||
    lang === 'kotlin' ||
    lang === 'java' ||
    lang === 'css';
  const sqlComments = lang === 'sql';

  let i = 0;
  while (i < line.length) {
    const ch = line[i];

    // Comments
    if (
      (slashComments && line.startsWith('//', i)) ||
      (hashComments && ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) ||
      (sqlComments && line.startsWith('--', i))
    ) {
      tokens.push({ kind: 'comment', text: line.slice(i) });
      break;
    }

    // Block comment inline
    if (slashComments && line.startsWith('/*', i)) {
      const end = line.indexOf('*/', i + 2);
      const slice = end >= 0 ? line.slice(i, end + 2) : line.slice(i);
      tokens.push({ kind: 'comment', text: slice });
      i += slice.length;
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j += 1;
          break;
        }
        j += 1;
      }
      const slice = line.slice(i, j);
      const after = line.slice(j).trimStart();
      if ((lang === 'json' || lang === 'javascript' || lang === 'typescript') && after.startsWith(':')) {
        tokens.push({ kind: 'key', text: slice });
      } else {
        tokens.push({ kind: 'string', text: slice });
      }
      i = j;
      continue;
    }

    // Numbers
    if (/\d/.test(ch) && (i === 0 || !/[A-Za-z_$]/.test(line[i - 1]))) {
      const numMatch = /^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)/.exec(line.slice(i));
      if (numMatch) {
        tokens.push({ kind: 'number', text: numMatch[0] });
        i += numMatch[0].length;
        continue;
      }
    }

    // Identifiers / Keywords / Types
    if (/[A-Za-z_$]/.test(ch)) {
      const idMatch = /^[A-Za-z0-9_$]+/.exec(line.slice(i));
      if (idMatch) {
        const word = idMatch[0];
        if (kwSet.has(word)) {
          tokens.push({ kind: 'keyword', text: word });
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && lang !== 'sql') {
          tokens.push({ kind: 'type', text: word });
        } else if (lang === 'yaml' && line.slice(i + word.length).startsWith(':')) {
          tokens.push({ kind: 'key', text: word });
        } else {
          tokens.push({ kind: 'plain', text: word });
        }
        i += word.length;
        continue;
      }
    }

    // Punctuation / operators
    if (/[{}()[\].,:;+-/*=<>!&|?@]/.test(ch)) {
      tokens.push({ kind: 'operator', text: ch });
      i += 1;
      continue;
    }

    // Plain run
    let k = i + 1;
    while (k < line.length && !/[A-Za-z0-9_$"''`#/{}()[\].,:;+-/*=<>!&|?@-]/.test(line[k])) {
      k += 1;
    }
    tokens.push({ kind: 'plain', text: line.slice(i, k) });
    i = k;
  }

  return tokens;
}

export function parseCsvRows(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }

    if (rows.length >= 250) break;
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
