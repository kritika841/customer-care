const HTML_ENTITY_MAP: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
};

/** Decode common named and numeric HTML entities cleanly without double-decoding. */
export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes("&")) return input;
  return input.replace(
    /&(#x[0-9a-f]+|#\d+|nbsp|amp|lt|gt|quot|apos|ndash|mdash|lsquo|rsquo|ldquo|rdquo|hellip);/gi,
    (match, code: string) => {
      const lower = code.toLowerCase();
      if (lower in HTML_ENTITY_MAP) return HTML_ENTITY_MAP[lower];
      if (lower.startsWith("#x")) {
        const cp = Number.parseInt(lower.slice(2), 16);
        if (cp === 9) return "\t";
        if (cp === 10) return "\n";
        if (cp === 13) return "";
        return Number.isFinite(cp) && cp >= 32 && cp <= 0x10ffff
          ? String.fromCodePoint(cp)
          : match;
      }
      if (lower.startsWith("#")) {
        const cp = Number.parseInt(lower.slice(1), 10);
        if (cp === 9) return "\t";
        if (cp === 10) return "\n";
        if (cp === 13) return "";
        return Number.isFinite(cp) && cp >= 32 && cp <= 0x10ffff
          ? String.fromCodePoint(cp)
          : match;
      }
      return match;
    },
  );
}

/** Normalize line endings, HTML entities, invisible whitespace, CID tags, and Gmail tel-link artifacts. */
export function cleanEmailArtifacts(value: unknown): string {
  const raw = String(value || "");
  if (!raw) return "";
  return decodeHtmlEntities(raw)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u00a0\u202f\u2007]/g, " ")
    .replace(/(?:\u200b|\u200c|\u200d|\ufeff)/g, "")
    .replace(/\[cid:[^\]]+\]/gi, "")
    .replace(/[ \t]*<\(\d{2,5}\)(?:%20|\s)+[\d\s-]+>/g, "")
    .replace(/[ \t]*<tel:[^>]+>/gi, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/^[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

type WordToken = { word: string; start: number; end: number };

function tokenizeWords(text: string): WordToken[] {
  const tokens: WordToken[] = [];
  const re = /[a-z0-9]+/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    tokens.push({
      word: m[0].toLowerCase(),
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  return tokens;
}

/**
 * Strip legacy duplicated plain+HTML bodies where an older MIME extractor
 * concatenated `text/plain` followed by an HTML-stripped copy of the same email.
 */
function stripConcatenatedDuplicate(text: string): string {
  if (text.length < 160) return text;
  const tokens = tokenizeWords(text);
  const anchorLen = tokens.length >= 36 ? 10 : 8;
  if (tokens.length < anchorLen * 2 + 4) return text;

  const anchor = tokens.slice(0, anchorLen).map((t) => t.word);
  if (anchor.join("").length < 32) return text;

  for (let i = anchorLen; i <= tokens.length - anchorLen; i++) {
    if (tokens[i].start < 60) continue;
    let matched = true;
    for (let k = 0; k < anchorLen; k++) {
      if (tokens[i + k].word !== anchor[k]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    // Duplicate copy must begin on a fresh line (allowing indentation / punctuation prefix)
    const beforeToken = text.slice(0, tokens[i].start);
    const lastNl = beforeToken.lastIndexOf("\n");
    if (lastNl < 0) continue;
    const linePrefix = beforeToken.slice(lastNl + 1).trim();
    if (linePrefix.length > 6) continue;

    // Verify high lexical overlap between the first copy and the candidate duplicate copy
    const firstSignificant = tokens
      .slice(0, i)
      .map((t) => t.word)
      .filter((w) => w.length >= 3);
    if (firstSignificant.length < 10) continue;

    const secondWindowEnd = Math.min(tokens.length, i + i + 40);
    const secondSet = new Set(
      tokens
        .slice(i, secondWindowEnd)
        .map((t) => t.word)
        .filter((w) => w.length >= 3),
    );
    let hits = 0;
    for (const w of firstSignificant) {
      if (secondSet.has(w)) hits++;
    }
    if (hits / firstSignificant.length >= 0.7) {
      return text.slice(0, lastNl).trim();
    }
  }
  return text;
}

const DATE_STARTER =
  "(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|\\d{1,4}[\\/\\-.]|\\d{1,2}[ \\t]+[A-Z][a-z]{2,9}|[A-Z][a-z]{2,9}[ \\t]+\\d{1,2})";

type QuoteBoundary = { index: number; isForwarded: boolean };

function findQuoteBoundary(text: string): QuoteBoundary | null {
  let best: QuoteBoundary | null = null;
  const consider = (index: number, isForwarded: boolean) => {
    if (index < 0) return;
    if (!best || index < best.index) {
      best = { index, isForwarded };
    }
  };

  // 1. Gmail / Apple Mail / Yahoo / Thunderbird `On <date/time> ... wrote:` (1 to 3 wrapped lines)
  const onWroteRe = new RegExp(
    `(?:^|\\n)[ \\t]*On[ \\t]+${DATE_STARTER}[^\\n]{0,180}(?:\\n[ \\t]*[^\\n]{0,180}){0,2}[ \\t]*wrote:[ \\t]*(?=\\n|$)`,
    "gi",
  );
  let m: RegExpExecArray | null;
  while ((m = onWroteRe.exec(text)) !== null) {
    const snippet = m[0];
    if (/\d|@/.test(snippet)) {
      const idx = m.index + (snippet.startsWith("\n") ? 1 : 0);
      consider(idx, false);
      break;
    }
  }

  // 2. Outlook / Exchange / OWA multi-line header block (allows blank lines / indented labels)
  const outlookMultiRe =
    /(?:^|\n)[ \t]*From:[ \t]*[^\n]*(?:\n[ \t]*[^\n]*){0,2}\n[ \t]*(?:Sent|Date):[ \t]*\S[^\n]*(?:\n[ \t]*[^\n]*){0,2}\n[ \t]*(?:To|Subject|Cc):[ \t]*/gi;
  if ((m = outlookMultiRe.exec(text)) !== null) {
    consider(m.index + (m[0].startsWith("\n") ? 1 : 0), false);
  }

  // 3. Flattened single-line Outlook block (from older HTML-stripped rows)
  const outlookInlineRe =
    /(?:^|\n)[ \t]*From:[ \t]+[^\n]{1,140}\b(?:Sent|Date):[ \t]+[^\n]{4,80}\bTo:[ \t]+/gi;
  if ((m = outlookInlineRe.exec(text)) !== null) {
    consider(m.index + (m[0].startsWith("\n") ? 1 : 0), false);
  }

  // 4. Original Message / Forwarded Message / Underscore rule delimiters
  const delimiterSpecs: Array<{ re: RegExp; isForwarded: boolean }> = [
    {
      re: /(?:^|\n)[ \t]*-{2,}[ \t]*Original Message[ \t]*-{2,}[ \t]*(?=\n|$)/gi,
      isForwarded: false,
    },
    {
      re: /(?:^|\n)[ \t]*-{2,}[ \t]*Forwarded message[ \t]*-{2,}[ \t]*(?=\n|$)/gi,
      isForwarded: true,
    },
    {
      re: /(?:^|\n)[ \t]*Begin forwarded message:[ \t]*(?=\n|$)/gi,
      isForwarded: true,
    },
    {
      re: /(?:^|\n)[ \t]*_{5,}[ \t]*(?=\n|$)/gm,
      isForwarded: false,
    },
    {
      re: /(?:^|\n)[ \t]*-{5,}[ \t]*\n[ \t]*From:[ \t]*/gi,
      isForwarded: false,
    },
  ];
  for (const spec of delimiterSpecs) {
    spec.re.lastIndex = 0;
    if ((m = spec.re.exec(text)) !== null) {
      consider(m.index + (m[0].startsWith("\n") ? 1 : 0), spec.isForwarded);
    }
  }

  return best;
}

/**
 * Clean legacy quoted tails where an older plain+HTML concatenation dumped a
 * duplicate copy of `visible` right after the first `On ... wrote:` header.
 */
function cleanQuotedSection(quoted: string, visible: string): string {
  const trimmed = quoted.trim();
  if (!trimmed) return "";

  const visTokens = tokenizeWords(visible);
  const anchorLen = Math.min(8, visTokens.length);
  if (anchorLen < 5) return trimmed;

  // Strip the leading `On ... wrote:` header line(s) from quoted to inspect what follows
  const leadHeaderRe = new RegExp(
    `^[ \\t]*On[ \\t]+${DATE_STARTER}[^\\n]{0,180}(?:\\n[ \\t]*[^\\n]{0,180}){0,2}[ \\t]*wrote:[ \\t]*\\n?`,
    "i",
  );
  const leadMatch = leadHeaderRe.exec(trimmed);
  if (!leadMatch) return trimmed;

  const afterLead = trimmed.slice(leadMatch[0].length).trimStart();
  if (!afterLead) return "";

  const afterTokens = tokenizeWords(afterLead.slice(0, 600));
  if (afterTokens.length < anchorLen) return trimmed;

  let startsWithSelfCopy = true;
  for (let i = 0; i < anchorLen; i++) {
    if (afterTokens[i].word !== visTokens[i].word) {
      startsWithSelfCopy = false;
      break;
    }
  }
  if (!startsWithSelfCopy) return trimmed;

  // Jump past the duplicated self-copy to the real inline `On ... wrote:` or `From: ... Sent:`
  const inlineNextOnRe = new RegExp(
    `(?:^|[ \\t\\n])On[ \\t]+${DATE_STARTER}[^\\n]{0,200}?wrote:`,
    "i",
  );
  const nextOn = inlineNextOnRe.exec(afterLead);
  if (nextOn && nextOn.index > 20) {
    return afterLead.slice(nextOn.index).trim();
  }
  const nextOutlook =
    /(?:^|\n)[ \t]*From:[ \t]*[^\n]*(?:\n[ \t]*[^\n]*){0,2}\n[ \t]*(?:Sent|Date):[ \t]*\S/i.exec(
      afterLead,
    );
  if (nextOutlook && nextOutlook.index > 20) {
    return afterLead.slice(nextOutlook.index).trim();
  }
  // If nothing remained except the orphaned self-copy, omit the redundant quoted block
  return "";
}

export type SplitEmailResult = {
  visible: string;
  quoted: string;
  isForwarded: boolean;
};

/**
 * Split an email body into:
 * - `visible`: the newest human-written message without quoted thread history or duplicate plain+HTML tails
 * - `quoted`: any stripped quoted reply / forwarded thread (cleaned of self-duplicates)
 * - `isForwarded`: true when the boundary was a forwarded-message delimiter
 */
export function splitEmailBody(value: unknown): SplitEmailResult {
  const cleaned = cleanEmailArtifacts(value);
  if (!cleaned) return { visible: "", quoted: "", isForwarded: false };

  const boundary = findQuoteBoundary(cleaned);
  let visiblePart = boundary ? cleaned.slice(0, boundary.index) : cleaned;
  let quotedPart = boundary ? cleaned.slice(boundary.index).trim() : "";
  const isForwarded = Boolean(boundary?.isForwarded);

  // Separate any inline `>` quoted lines from visiblePart
  const keptLines: string[] = [];
  const angleQuotedLines: string[] = [];
  for (const line of visiblePart.split("\n")) {
    if (/^\s*>/.test(line)) {
      angleQuotedLines.push(line);
    } else {
      keptLines.push(line);
    }
  }

  visiblePart = keptLines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Remove concatenated plain+HTML duplicate from visiblePart (legacy stored messages)
  visiblePart = stripConcatenatedDuplicate(visiblePart);

  if (angleQuotedLines.length > 0) {
    const angleBlock = angleQuotedLines.join("\n").trim();
    quotedPart = quotedPart ? `${angleBlock}\n\n${quotedPart}` : angleBlock;
  }

  // Never collapse a pure-forwarded or fully-quoted email into an empty bubble
  if (!visiblePart) {
    return {
      visible: stripConcatenatedDuplicate(cleaned),
      quoted: "",
      isForwarded,
    };
  }

  const cleanedQuoted = quotedPart
    ? cleanQuotedSection(quotedPart, visiblePart)
        .replace(/\n{3,}/g, "\n\n")
        .trim()
    : "";

  return {
    visible: visiblePart,
    quoted: cleanedQuoted,
    isForwarded,
  };
}

/** Return the newest human-written part of an email without quoted thread history. */
export function visibleEmailBody(value: unknown): string {
  return splitEmailBody(value).visible;
}

/**
 * Normalize a freshly-extracted Gmail message body for DB storage:
 * - Always strips duplicate plain+HTML artifacts and entities
 * - Strips redundant reply quote chains (`On ... wrote:`, Outlook headers)
 * - Preserves forwarded emails and very short "see below" notes so agents can expand them
 */
export function normalizeEmailForStorage(value: unknown): string {
  const cleaned = stripConcatenatedDuplicate(cleanEmailArtifacts(value));
  if (!cleaned) return "";
  const { visible, quoted, isForwarded } = splitEmailBody(cleaned);
  if (!quoted) return visible;
  if (isForwarded || visible.length < 60) {
    const combined = `${visible}\n\n${quoted}`.trim();
    return combined.slice(0, 16000);
  }
  return visible;
}
