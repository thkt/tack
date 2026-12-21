type Piece = { kept: boolean; text: string };

const ESCAPABLE = /^[!"$%&'()*+,\-./:;<=>?[\\\]^_`{|}~]$/;
const ESCAPED_BACKTICK = "\\`";

const piecesOf = (text: string): Piece[] => {
  const pieces: Piece[] = [];
  let plain = "";
  const keep = (kept: string) => {
    if (plain !== "") pieces.push({ kept: false, text: plain });
    pieces.push({ kept: true, text: kept });
    plain = "";
  };
  for (let at = 0; at < text.length;) {
    if (text[at] === "\\" && ESCAPABLE.test(text[at + 1] ?? "")) {
      keep(text.slice(at, at + 2));
      at += 2;
      continue;
    }
    if (text[at] !== "`") {
      plain += text[at];
      at += 1;
      continue;
    }
    const run = (/^`+/.exec(text.slice(at)) as RegExpExecArray)[0];
    const closing = new RegExp(`(?<!\`)${run}(?!\`)`, "g");
    closing.lastIndex = at + run.length;
    const closed = closing.exec(text);
    if (closed === null) {
      plain += ESCAPED_BACKTICK.repeat(run.length);
      at += run.length;
      continue;
    }
    keep(text.slice(at, closed.index + run.length));
    at = closed.index + run.length;
  }
  return plain === "" ? pieces : [...pieces, { kept: false, text: plain }];
};

type Region = { start: number; end: number };

type Span = { from: number; to: number };

const REFERENCE = /^(?:\\?#\d+|gh-\d+|\\?@[A-Za-z0-9-]+)/i;
const NUMBERED_GH = /gh-\d/i;
const URL_START = /^https?:\/\//i;
const URL_END = /[\s<]/;
const SPACE = /\s/;
const LINKED_PREFIX = /[\w./-]/;
const ALNUM = /[A-Za-z0-9]/;

const regionsOf = (whole: string, plains: Span[]): Region[] => {
  const regions: Region[] = [];
  let urlEnd = 0;
  for (const { from, to } of plains) {
    let consumed = from;
    for (let at = Math.max(from, urlEnd); at < to;) {
      if (
        (at === 0 || SPACE.test(whole[at - 1])) &&
        URL_START.test(whole.slice(at))
      ) {
        const end = whole.slice(at).search(URL_END);
        urlEnd = end === -1 ? whole.length : at + end;
        at = urlEnd;
        continue;
      }
      const found = REFERENCE.exec(whole.slice(at, to));
      if (found === null) {
        at += 1;
        continue;
      }
      const end = at + found[0].length;
      const mention = found[0].includes("@");
      const last = regions.at(-1);
      let start = at;
      if (!found[0].startsWith("\\") && !mention) {
        while (start > consumed && LINKED_PREFIX.test(whole[start - 1]))
          start -= 1;
      }
      const joins = last !== undefined && last.end === start;
      if (
        mention &&
        !joins &&
        ALNUM.test(whole[at - 1] ?? "") &&
        !NUMBERED_GH.test(found[0])
      ) {
        consumed = end;
        at = end;
        continue;
      }
      if (joins) last.end = end;
      else regions.push({ start, end });
      consumed = end;
      at = end;
    }
  }
  return regions;
};

const quotePlain = (
  whole: string,
  { from, to }: Span,
  regions: Region[],
  quote: string,
): string => {
  let quoted = "";
  let copied = from;
  for (const { start, end } of regions.filter(
    (region) => region.start >= from && region.end <= to,
  )) {
    const previous = start > from ? whole[start - 1] : "";
    const before = previous === "`" ? " " : previous === "\\" ? "\\" : "";
    const after = whole[end] === "`" ? " " : "";
    quoted += `${whole.slice(copied, start)}${before}${quote}${whole.slice(start, end).replaceAll("\\", "")}${quote}${after}`;
    copied = end;
  }
  return quoted + whole.slice(copied, to);
};

export const quoteReferences = (text: string): string => {
  let whole = "";
  const pieces = piecesOf(text).map((piece) => {
    const from = whole.length;
    whole += piece.text;
    return { ...piece, from, to: whole.length };
  });
  const quote = pieces.some((piece) => piece.text.includes(ESCAPED_BACKTICK))
    ? "``"
    : "`";
  const regions = regionsOf(
    whole,
    pieces.filter((piece) => !piece.kept),
  );
  return pieces
    .map((piece) =>
      piece.kept ? piece.text : quotePlain(whole, piece, regions, quote),
    )
    .reduce(
      (joined, piece) =>
        joined +
        (joined.endsWith("`") && piece.startsWith("`") ? " " : "") +
        piece,
      "",
    );
};
