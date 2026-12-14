type Frame = "object-start" | "key" | "colon" | "object-value" | "object-end"
  | "array-start" | "array-value" | "array-end";

const maxIndentationCharacters = 16 * 1024 * 1024;

export function needsJsonWorker(input: string): boolean {
  if (input.length >= 64 * 1024) return true;
  // Opening delimiters give a cheap upper bound on nesting without parsing on the UI thread.
  let openings = 0;
  const delimiters = /[[{]/g;
  while (delimiters.test(input)) {
    if (++openings >= 128) return true;
  }
  return false;
}

export function formatJson(input: string, indent: string): string {
  const whitespace = /[ \t\r\n]*/y;
  const scalar = /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
  const stack: Frame[] = [];
  const output: string[] = [];
  let cursor = 0;
  let previous = "";
  let readRoot = false;
  let indentationCharacters = 0;

  function fail(message: string): never {
    const lines = input.slice(0, cursor).split(/\r\n|\r|\n/);
    throw new SyntaxError(`${message} (line ${lines.length}, column ${lines[lines.length - 1].length + 1}).`);
  }

  function stringToken() {
    cursor++;
    while (cursor < input.length) {
      const char = input[cursor];
      if (char === '"') {
        cursor++;
        return;
      }
      if (input.charCodeAt(cursor) < 0x20) fail("Unexpected control character in string");
      if (char === "\\") {
        cursor++;
        const escape = input[cursor];
        if (escape === "u") {
          for (let digit = 0; digit < 4; digit++) {
            cursor++;
            if (!/[0-9a-f]/i.test(input[cursor] ?? "")) fail("Expected a hexadecimal digit");
          }
        } else if (!escape || !'"\\/bfnrt'.includes(escape)) {
          fail("Invalid string escape");
        }
      }
      cursor++;
    }
    fail("Unterminated string");
  }

  function valueToken(char: string) {
    if (char === "{" || char === "[") {
      stack.push(char === "{" ? "object-start" : "array-start");
      cursor++;
    } else if (char === '"') {
      stringToken();
    } else {
      scalar.lastIndex = cursor;
      if (!scalar.test(input)) fail("Expected a JSON value");
      cursor = scalar.lastIndex;
    }
  }

  while (true) {
    whitespace.lastIndex = cursor;
    whitespace.test(input);
    cursor = whitespace.lastIndex;
    const top = stack.length - 1;
    const frame = stack[top];
    if (readRoot && !frame) {
      if (cursor < input.length) fail("Unexpected text after the JSON value");
      if (indentationCharacters > maxIndentationCharacters) {
        throw new RangeError("This draft needs too much indentation. Choose Minify to format it.");
      }
      return output.join("");
    }

    const start = cursor;
    const char = input[cursor] ?? "";
    let closing = false;
    switch (frame) {
      case "object-start":
      case "key":
        if (frame === "object-start" && char === "}") {
          stack.pop();
          cursor++;
          closing = true;
          break;
        }
        if (char !== '"') fail("Expected a quoted property name");
        stringToken();
        stack[top] = "colon";
        break;
      case "object-end":
        if (char === "}") {
          stack.pop();
          closing = true;
        } else {
          if (char !== ",") fail("Expected ',' or '}'");
          stack[top] = "key";
        }
        cursor++;
        break;
      case "colon":
        if (char !== ":") fail("Expected ':' after the property name");
        stack[top] = "object-value";
        cursor++;
        break;
      case "object-value":
        stack[top] = "object-end";
        valueToken(char);
        break;
      case "array-start":
      case "array-value":
        if (frame === "array-start" && char === "]") {
          stack.pop();
          cursor++;
          closing = true;
        } else {
          stack[top] = "array-end";
          valueToken(char);
        }
        break;
      case "array-end":
        if (char === "]") {
          stack.pop();
          closing = true;
        } else {
          if (char !== ",") fail("Expected ',' or ']'");
          stack[top] = "array-value";
        }
        cursor++;
        break;
      default:
        readRoot = true;
        valueToken(char);
    }

    if (indent && indentationCharacters <= maxIndentationCharacters) {
      const opens = previous === "{" || previous === "[";
      if (previous === ":") output.push(" ");
      else if (closing ? !opens : opens || previous === ",") {
        const depth = closing ? stack.length : top + 1;
        indentationCharacters += indent.length * depth;
        if (indentationCharacters <= maxIndentationCharacters) {
          output.push("\n", indent.repeat(depth));
        }
      }
    }
    if (indentationCharacters <= maxIndentationCharacters) output.push(input.slice(start, cursor));
    previous = char;
  }
}

export type JsonFormatResult = { output: string } | { error: string; syntaxError?: boolean };

export function checkJson(input: string, indent: string): JsonFormatResult {
  try {
    return { output: formatJson(input, indent) };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      syntaxError: error instanceof SyntaxError,
    };
  }
}
