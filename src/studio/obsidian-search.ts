import type { StudioPost } from "./types";

export interface SearchMatchResult {
  post: StudioPost;
  snippet: string;
}

type Token =
  | { type: "LPAREN" }
  | { type: "RPAREN" }
  | { type: "OR" }
  | { type: "NOT" }
  | { type: "OPERATOR"; name: string }
  | { type: "PROP"; name: string; value?: string; hasValue: boolean }
  | { type: "REGEX"; pattern: string; flags: string }
  | { type: "TEXT"; value: string; quoted: boolean };

type Expr =
  | { type: "AND"; left: Expr; right: Expr }
  | { type: "OR"; left: Expr; right: Expr }
  | { type: "NOT"; inner: Expr }
  | { type: "TERM"; value: string; regex?: RegExp }
  | { type: "OP"; name: string; arg: Expr }
  | { type: "PROP"; name: string; value?: string; hasValue: boolean; regex?: RegExp }
  | { type: "MOD"; caseSensitive: boolean; inner: Expr };

function tokenize(query: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = query.length;

  while (i < len) {
    if (/\s/.test(query[i])) {
      i++;
      continue;
    }

    const ch = query[i];
    if (ch === "(") {
      tokens.push({ type: "LPAREN" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "RPAREN" });
      i++;
      continue;
    }

    if (ch === "-" && i + 1 < len && !/\s/.test(query[i + 1])) {
      tokens.push({ type: "NOT" });
      i++;
      continue;
    }

    // Property search: [prop] or [prop:value]
    if (ch === "[") {
      const closeIdx = query.indexOf("]", i + 1);
      if (closeIdx !== -1) {
        const inner = query.slice(i + 1, closeIdx).trim();
        const colonIdx = inner.indexOf(":");
        if (colonIdx !== -1) {
          const name = inner.slice(0, colonIdx).trim();
          let val = inner.slice(colonIdx + 1).trim();
          if (
            (val.startsWith('"') && val.endsWith('"')) ||
            (val.startsWith("'") && val.endsWith("'"))
          ) {
            val = val.slice(1, -1);
          }
          tokens.push({ type: "PROP", name, value: val, hasValue: true });
        } else {
          tokens.push({ type: "PROP", name: inner, hasValue: false });
        }
        i = closeIdx + 1;
        continue;
      }
    }

    // Quoted string
    if (ch === '"') {
      let val = "";
      i++;
      while (i < len) {
        if (query[i] === "\\" && i + 1 < len) {
          val += query[i + 1];
          i += 2;
        } else if (query[i] === '"') {
          i++;
          break;
        } else {
          val += query[i];
          i++;
        }
      }
      tokens.push({ type: "TEXT", value: val, quoted: true });
      continue;
    }

    // Regex literal /pattern/flags
    if (ch === "/") {
      let pattern = "";
      let j = i + 1;
      let closed = false;
      while (j < len) {
        if (query[j] === "\\" && j + 1 < len) {
          pattern += query[j] + query[j + 1];
          j += 2;
        } else if (query[j] === "/") {
          closed = true;
          j++;
          break;
        } else {
          pattern += query[j];
          j++;
        }
      }
      if (closed && pattern.length > 0) {
        let flags = "";
        while (j < len && /[imsug]/.test(query[j])) {
          flags += query[j];
          j++;
        }
        tokens.push({ type: "REGEX", pattern, flags });
        i = j;
        continue;
      }
    }

    // Word or operator:
    let word = "";
    while (i < len && !/[\s()]/.test(query[i])) {
      if (query[i] === ":" && isKnownOperator(word)) {
        i++;
        tokens.push({ type: "OPERATOR", name: word.toLowerCase() });
        word = "";
        break;
      }
      word += query[i];
      i++;
    }

    if (word) {
      if (word === "OR") {
        tokens.push({ type: "OR" });
      } else {
        tokens.push({ type: "TEXT", value: word, quoted: false });
      }
    }
  }

  return tokens;
}

const KNOWN_OPERATORS = new Set([
  "path",
  "file",
  "tag",
  "content",
  "line",
  "section",
  "block",
  "match-case",
  "ignore-case",
]);

function isKnownOperator(word: string): boolean {
  return KNOWN_OPERATORS.has(word.toLowerCase());
}

function parseRegex(pattern: string, flags: string, caseSensitive: boolean): RegExp | undefined {
  try {
    let f = flags.replace(/g/g, "");
    if (!caseSensitive && !f.includes("i")) f += "i";
    return new RegExp(pattern, f);
  } catch {
    return undefined;
  }
}

class Parser {
  private pos = 0;
  private tokens: Token[];
  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  parse(): Expr | null {
    if (this.tokens.length === 0) return null;
    return this.parseOr();
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(): Token | undefined {
    return this.tokens[this.pos++];
  }

  private parseOr(): Expr | null {
    let left = this.parseAnd();
    if (!left) return null;

    while (this.peek()?.type === "OR") {
      this.consume();
      const right = this.parseAnd();
      if (!right) break;
      left = { type: "OR", left, right };
    }
    return left;
  }

  private parseAnd(): Expr | null {
    let left = this.parseUnary();
    if (!left) return null;

    while (true) {
      const next = this.peek();
      if (!next || next.type === "RPAREN" || next.type === "OR") break;
      const right = this.parseUnary();
      if (!right) break;
      left = { type: "AND", left, right };
    }
    return left;
  }

  private parseUnary(): Expr | null {
    const tok = this.peek();
    if (!tok) return null;

    if (tok.type === "NOT") {
      this.consume();
      const inner = this.parseUnary();
      if (!inner) return null;
      return { type: "NOT", inner };
    }

    if (tok.type === "OPERATOR") {
      this.consume();
      const arg = this.parseUnary();
      if (!arg) return { type: "TERM", value: `${tok.name}:` };
      if (tok.name === "match-case") {
        return { type: "MOD", caseSensitive: true, inner: arg };
      }
      if (tok.name === "ignore-case") {
        return { type: "MOD", caseSensitive: false, inner: arg };
      }
      return { type: "OP", name: tok.name, arg };
    }

    if (tok.type === "LPAREN") {
      this.consume();
      const inner = this.parseOr();
      if (this.peek()?.type === "RPAREN") {
        this.consume();
      }
      return inner;
    }

    if (tok.type === "PROP") {
      this.consume();
      return {
        type: "PROP",
        name: tok.name,
        value: tok.value,
        hasValue: tok.hasValue,
      };
    }

    if (tok.type === "REGEX") {
      this.consume();
      return {
        type: "TERM",
        value: `/${tok.pattern}/${tok.flags}`,
        regex: parseRegex(tok.pattern, tok.flags, false),
      };
    }

    if (tok.type === "TEXT") {
      this.consume();
      return { type: "TERM", value: tok.value };
    }

    this.consume();
    return null;
  }
}

interface MatchContext {
  post: StudioPost;
  caseSensitive: boolean;
  scope: "all" | "path" | "file" | "tag" | "content";
  snippetTarget?: string;
}

function textMatches(
  haystack: string,
  needle: string,
  caseSensitive: boolean,
  regex?: RegExp
): boolean {
  if (regex) {
    if (caseSensitive && regex.ignoreCase) {
      const csRegex = new RegExp(
        regex.source,
        regex.flags.replace("i", "")
      );
      return csRegex.test(haystack);
    }
    return regex.test(haystack);
  }
  if (caseSensitive) return haystack.includes(needle);
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

function getPropValues(post: StudioPost, propName: string): string[] | null {
  const fm = post.frontmatter as unknown as Record<string, unknown>;
  const key = Object.keys(fm).find(
    k => k.toLowerCase() === propName.toLowerCase()
  );
  if (!key) return null;
  const val = fm[key];
  if (val === null || val === undefined || val === "") return [];
  if (Array.isArray(val)) return val.map(v => String(v));
  return [String(val)];
}

function splitMarkdownSections(body: string): string[] {
  const lines = body.split(/\r?\n/);
  const sections: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (/^#{1,6}\s/.test(line) && current.length > 0) {
      sections.push(current.join("\n"));
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) sections.push(current.join("\n"));
  return sections;
}

function evalInText(
  expr: Expr,
  text: string,
  caseSensitive: boolean
): boolean {
  switch (expr.type) {
    case "AND":
      return (
        evalInText(expr.left, text, caseSensitive) &&
        evalInText(expr.right, text, caseSensitive)
      );
    case "OR":
      return (
        evalInText(expr.left, text, caseSensitive) ||
        evalInText(expr.right, text, caseSensitive)
      );
    case "NOT":
      return !evalInText(expr.inner, text, caseSensitive);
    case "MOD":
      return evalInText(expr.inner, text, expr.caseSensitive);
    case "TERM":
      return textMatches(text, expr.value, caseSensitive, expr.regex);
    case "OP":
      return evalInText(expr.arg, text, caseSensitive);
    default:
      return false;
  }
}

function evaluateExpr(expr: Expr, ctx: MatchContext): boolean {
  const { post, caseSensitive, scope } = ctx;
  switch (expr.type) {
    case "AND":
      return evaluateExpr(expr.left, ctx) && evaluateExpr(expr.right, ctx);
    case "OR":
      return evaluateExpr(expr.left, ctx) || evaluateExpr(expr.right, ctx);
    case "NOT":
      return !evaluateExpr(expr.inner, ctx);
    case "MOD":
      return evaluateExpr(expr.inner, {
        ...ctx,
        caseSensitive: expr.caseSensitive,
      });
    case "PROP": {
      const vals = getPropValues(post, expr.name);
      if (vals === null || vals.length === 0) return false;
      if (!expr.hasValue) return true;
      const target = expr.value ?? "";
      return vals.some(v => textMatches(v, target, caseSensitive));
    }
    case "OP": {
      if (expr.name === "path") {
        return evaluateExpr(expr.arg, { ...ctx, scope: "path" });
      }
      if (expr.name === "file") {
        return evaluateExpr(expr.arg, { ...ctx, scope: "file" });
      }
      if (expr.name === "tag") {
        return evaluateExpr(expr.arg, { ...ctx, scope: "tag" });
      }
      if (expr.name === "content") {
        return evaluateExpr(expr.arg, { ...ctx, scope: "content" });
      }
      if (expr.name === "line") {
        const lines = post.body.split(/\r?\n/);
        const matchedLine = lines.find(line =>
          evalInText(expr.arg, line, caseSensitive)
        );
        if (matchedLine !== undefined) {
          ctx.snippetTarget = matchedLine.trim();
          return true;
        }
        return false;
      }
      if (expr.name === "section") {
        const sections = splitMarkdownSections(post.body);
        const matchedSec = sections.find(sec =>
          evalInText(expr.arg, sec, caseSensitive)
        );
        if (matchedSec !== undefined) {
          ctx.snippetTarget = matchedSec.split(/\r?\n/)[0]?.trim();
          return true;
        }
        return false;
      }
      if (expr.name === "block") {
        const blocks = post.body.split(/\r?\n\s*\r?\n/);
        const matchedBlock = blocks.find(b =>
          evalInText(expr.arg, b, caseSensitive)
        );
        if (matchedBlock !== undefined) {
          ctx.snippetTarget = matchedBlock.trim().split(/\r?\n/)[0];
          return true;
        }
        return false;
      }
      return evaluateExpr(expr.arg, ctx);
    }
    case "TERM": {
      const fileName = post.relPath.split("/").pop() || post.relPath;
      const fileBase = fileName.replace(/\.(md|mdx)$/i, "");
      if (scope === "path") {
        return textMatches(post.relPath, expr.value, caseSensitive, expr.regex);
      }
      if (scope === "file") {
        return (
          textMatches(fileName, expr.value, caseSensitive, expr.regex) ||
          textMatches(fileBase, expr.value, caseSensitive, expr.regex)
        );
      }
      if (scope === "tag") {
        const tagNeedle = expr.value.replace(/^#/, "");
        return post.frontmatter.tags.some(t =>
          textMatches(t.replace(/^#/, ""), tagNeedle, caseSensitive, expr.regex)
        );
      }
      if (scope === "content") {
        const matched = findMatchingLine(
          post.body,
          expr.value,
          caseSensitive,
          expr.regex
        );
        if (matched !== null) {
          ctx.snippetTarget = matched;
          return true;
        }
        return false;
      }

      // Default "all" scope: title, relPath, tags, description, body
      if (
        textMatches(post.frontmatter.title, expr.value, caseSensitive, expr.regex) ||
        textMatches(post.relPath, expr.value, caseSensitive, expr.regex) ||
        textMatches(
          post.frontmatter.tags.join(" "),
          expr.value,
          caseSensitive,
          expr.regex
        ) ||
        textMatches(
          post.frontmatter.description,
          expr.value,
          caseSensitive,
          expr.regex
        )
      ) {
        return true;
      }
      const matchedLine = findMatchingLine(
        post.body,
        expr.value,
        caseSensitive,
        expr.regex
      );
      if (matchedLine !== null) {
        ctx.snippetTarget = matchedLine;
        return true;
      }
      return false;
    }
  }
}

function findMatchingLine(
  body: string,
  needle: string,
  caseSensitive: boolean,
  regex?: RegExp
): string | null {
  if (!body) return null;
  const lines = body.split(/\r?\n/);
  for (const line of lines) {
    if (textMatches(line, needle, caseSensitive, regex)) {
      return line.trim();
    }
  }
  return null;
}

export function searchStudioPosts(
  posts: StudioPost[],
  rawQuery: string
): SearchMatchResult[] {
  const query = rawQuery.trim();
  if (!query) {
    return posts.map(post => ({ post, snippet: "" }));
  }

  const tokens = tokenize(query);
  const ast = new Parser(tokens).parse();
  if (!ast) {
    return posts.map(post => ({ post, snippet: "" }));
  }

  const results: SearchMatchResult[] = [];
  for (const post of posts) {
    const ctx: MatchContext = {
      post,
      caseSensitive: false,
      scope: "all",
    };
    if (evaluateExpr(ast, ctx)) {
      results.push({
        post,
        snippet: ctx.snippetTarget
          ? ctx.snippetTarget.slice(0, 90)
          : post.frontmatter.description.slice(0, 90),
      });
    }
  }
  return results;
}
