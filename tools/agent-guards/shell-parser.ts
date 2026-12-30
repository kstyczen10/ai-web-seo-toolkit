/**
 * Reads a small part of Bash and PowerShell exactly, and refuses everything
 * else. It is not a complete shell parser and does not isolate anything.
 */
import { GuardError } from './hook.ts';

export type Dialect = 'bash' | 'powershell';

export interface Word {
  text: string;
  /** Contains a value that is only known when the command runs. */
  dynamic: boolean;
  /** Contains an unquoted *, ? or [. */
  glob: boolean;
  quoted: boolean;
}

export interface Command {
  /** Names of variables that are set for this command. */
  assignments: string[];
  words: Word[];
  /** Files that the shell opens for reading and writing. */
  reads: Word[];
  writes: Word[];
  /** Standard input comes from a pipe or from text in the command. */
  hasInput: boolean;
}

const MAX_DEPTH = 4;
const unsupported = (what: string) =>
  new GuardError(
    `${what} is not supported by the command guard; use separate simple commands`,
  );

const BASH_KEYWORDS = new Set(
  '! { } [[ ]] if then else elif fi for while until do done case esac select function coproc in'.split(
    ' ',
  ),
);
const POWERSHELL_KEYWORDS = new Set(
  'if else elseif for foreach while do until switch try catch finally function filter param class enum using trap return throw exit begin process end data workflow configuration parallel sequence inlinescript break continue'.split(
    ' ',
  ),
);
/** Values that are known well enough to check the rest of the word. */
const BASH_FOLDERS = new Map([
  ['HOME', '~'],
  ['PWD', '.'],
  ['CLAUDE_PROJECT_DIR', '.'],
]);
const POWERSHELL_CONSTANTS = /^\$(?:null|true|false)(?![\w:.[({])/i;
const POWERSHELL_ESCAPES = new Map([
  ['n', '\n'],
  ['t', '\t'],
  ['"', '"'],
  ['$', '$'],
  ['`', '`'],
]);

const newCommand = (hasInput = false): Command => ({
  assignments: [],
  words: [],
  reads: [],
  writes: [],
  hasInput,
});
const newWord = (): Word => ({
  text: '',
  dynamic: false,
  glob: false,
  quoted: false,
});
const isUsed = (command: Command) =>
  command.words.length + command.assignments.length > 0 ||
  command.reads.length + command.writes.length > 0;

/** What both dialects share: position, finished commands and pipes. */
class Reader {
  readonly source: string;
  position = 0;
  readonly commands: Command[] = [];
  protected current = newCommand();
  /** After an operator such as && or |, another command must follow. */
  private incomplete = false;

  constructor(source: string) {
    this.source = source;
  }

  protected at(text: string): boolean {
    return this.source.startsWith(text, this.position);
  }

  protected match(pattern: RegExp): RegExpExecArray | null {
    return pattern.exec(this.source.slice(this.position, this.position + 200));
  }

  protected finish(operator: '' | '&&' | '||' | '|' = ''): void {
    if (isUsed(this.current)) {
      this.commands.push(this.current);
      this.incomplete = false;
    } else if (operator) {
      throw unsupported(`an operator without a command`);
    }
    if (operator) this.incomplete = true;
    this.current = newCommand(operator === '|');
  }

  protected complete(): void {
    // A line break after && or | continues the command, so only the end counts.
    this.finish();
    if (this.incomplete) throw unsupported('an unfinished command');
  }
}

class BashReader extends Reader {
  private heredocs: { delimiter: string; tabs: boolean; literal: boolean }[] =
    [];

  /** Reads commands up to the end, or up to the closing parenthesis. */
  readList(depth: number, nested: boolean): void {
    if (depth > MAX_DEPTH) throw unsupported('deep nesting');
    const outerHeredocs = this.heredocs;
    this.heredocs = [];
    for (;;) {
      const char = this.source[this.position];
      if (char === undefined) {
        if (nested) throw unsupported('an unclosed parenthesis');
        break;
      }
      if (char === ' ' || char === '\t') this.position++;
      else if (this.at('\\\n')) this.position += 2;
      else if (char === '#') this.skipComment();
      else if (char === '\n') {
        this.position++;
        this.finish();
        this.readHeredocs();
      } else if (this.at(';;') || this.at(';&')) {
        throw unsupported('a case statement');
      } else if (char === ';') this.end(1);
      else if (this.at('&&')) this.end(2, '&&');
      else if (this.at('||')) this.end(2, '||');
      else if (this.at('|&')) this.end(2, '|');
      else if (char === '|') this.end(1, '|');
      else if (this.match(/^(?:\d*|&)[<>]/)) this.readRedirect(depth);
      else if (char === '&') this.end(1);
      else if (char === '(') this.readSubshell(depth);
      else if (char === ')') {
        if (!nested) throw unsupported('an unexpected parenthesis');
        this.position++;
        break;
      } else this.addWord(this.readWord(depth));
    }
    if (this.heredocs.length > 0)
      throw unsupported('an unclosed here-document');
    this.heredocs = outerHeredocs;
    this.complete();
  }

  private end(length: number, operator: '' | '&&' | '||' | '|' = ''): void {
    this.position += length;
    this.finish(operator);
  }

  private skipComment(): void {
    const end = this.source.indexOf('\n', this.position);
    this.position = end < 0 ? this.source.length : end;
  }

  private readSubshell(depth: number): void {
    if (isUsed(this.current) || this.at('((')) {
      throw unsupported('a function, array or arithmetic expression');
    }
    this.position++;
    this.readNested(depth);
    // Redirections of the whole group would not belong to one command.
    if (!this.match(/^[ \t]*(?:$|[\n;)|]|&(?!>))/)) {
      throw unsupported('text after a parenthesis');
    }
    const pipe = this.match(/^[ \t]*\|(?!\|)/);
    const next = this.match(/^[ \t]*(?:&&|\|\||\|&?)/)?.[0] ?? '';
    this.position += next.length;
    this.current = newCommand(pipe !== null);
  }

  private readNested(depth: number): void {
    const outer = this.current;
    this.current = newCommand();
    this.readList(depth + 1, true);
    this.current = outer;
  }

  private addWord(word: Word): void {
    const { words, assignments } = this.current;
    if (words.length === 0) {
      const name = /^([A-Za-z_]\w*)\+?=/.exec(word.text)?.[1];
      if (name !== undefined) {
        assignments.push(name);
        return;
      }
      if (!word.quoted && BASH_KEYWORDS.has(word.text)) {
        throw unsupported(`the keyword ${word.text}`);
      }
    }
    words.push(word);
  }

  private readRedirect(depth: number): void {
    const operator =
      this.match(/^(?:&>>?|\d*(?:<<<|<<-?|<>|<&|>&|>>|>\||<|>))/)?.[0] ?? '';
    this.position += operator.length;
    if (this.at('(')) throw unsupported('process substitution');
    const kind = operator.replace(/^\d+/, '');
    if (kind === '<>') throw unsupported('the operator <>');
    this.position += this.match(/^[ \t]*/)?.[0].length ?? 0;
    const target = this.readWord(depth);
    if (kind === '<<' || kind === '<<-') {
      this.current.hasInput = true;
      this.heredocs.push({
        delimiter: target.text,
        tabs: kind === '<<-',
        literal: target.quoted,
      });
    } else if (kind === '<<<') this.current.hasInput = true;
    else if (kind === '<&' || kind === '>&') {
      if (!/^(?:\d+|-)$/.test(target.text)) {
        throw unsupported(`the operator ${kind} with a file`);
      }
    } else if (kind === '<') {
      this.current.hasInput = true;
      this.current.reads.push(target);
    } else this.current.writes.push(target);
  }

  private readHeredocs(): void {
    for (const { delimiter, tabs, literal } of this.heredocs) {
      for (;;) {
        if (this.position >= this.source.length) {
          throw unsupported('an unclosed here-document');
        }
        let end = this.source.indexOf('\n', this.position);
        if (end < 0) end = this.source.length;
        const line = this.source.slice(this.position, end);
        this.position = end + 1;
        if ((tabs ? line.replace(/^\t+/, '') : line) === delimiter) break;
        if (!literal && /[`]|\$[({]|\\$/.test(line)) {
          throw unsupported('a here-document without a quoted end word');
        }
      }
    }
    this.position = Math.min(this.position, this.source.length);
    this.heredocs = [];
  }

  private readWord(depth: number): Word {
    const word = newWord();
    const start = this.position;
    for (;;) {
      const char = this.source[this.position];
      if (char === undefined || /[\s;&|<>)]/.test(char)) break;
      if (char === '(') throw unsupported('a function, array or pattern list');
      if (char === '`') throw unsupported('a backtick substitution');
      if (char === "'") {
        const end = this.source.indexOf("'", this.position + 1);
        if (end < 0) throw unsupported('an unclosed quotation mark');
        word.text += this.source.slice(this.position + 1, end);
        word.quoted = true;
        this.position = end + 1;
      } else if (char === '"') this.readDoubleQuotes(word, depth);
      else if (char === '\\') {
        const next = this.source[this.position + 1];
        if (next === undefined) throw unsupported('a backslash at the end');
        if (next !== '\n') {
          word.text += next;
          word.quoted = true;
        }
        this.position += 2;
      } else if (char === '$') this.readExpansion(word, depth, false);
      else {
        if (char === '{' && this.match(/^\{[^\s{}]*(?:,|\.\.)/)) {
          throw unsupported('a brace expansion');
        }
        if (/[*?[]/.test(char)) word.glob = true;
        word.text += char;
        this.position++;
      }
    }
    if (this.position === start) throw unsupported('a missing file name');
    if (
      this.heredocs.length > 0 &&
      this.source.slice(start, this.position).includes('\n')
    ) {
      throw unsupported('a line break between a here-document and its text');
    }
    return word;
  }

  private readDoubleQuotes(word: Word, depth: number): void {
    word.quoted = true;
    this.position++;
    for (;;) {
      const char = this.source[this.position];
      if (char === undefined) throw unsupported('an unclosed quotation mark');
      if (char === '"') break;
      if (char === '`') throw unsupported('a backtick substitution');
      if (char === '$') this.readExpansion(word, depth, true);
      else if (char === '\\') {
        const next = this.source[this.position + 1] ?? '';
        if (next !== '\n')
          word.text += /[$`"\\]/.test(next) ? next : `\\${next}`;
        this.position += 2;
      } else {
        word.text += char;
        this.position++;
      }
    }
    this.position++;
  }

  private readExpansion(word: Word, depth: number, quoted: boolean): void {
    if (this.at('$((') || this.at('$[')) throw unsupported('arithmetic');
    if (!quoted && (this.at("$'") || this.at('$"'))) {
      throw unsupported('a special quotation mark');
    }
    if (this.at('$(')) {
      this.position += 2;
      this.readNested(depth);
      word.dynamic = true;
      return;
    }
    const variable = this.match(/^\$(?:\{(\w+)\}|([A-Za-z_]\w*|[\d@*#?$!-]))/);
    if (variable) {
      const name = variable[1] ?? variable[2] ?? '';
      if (/token|secret|passw|credential|key|auth/i.test(name)) {
        throw unsupported('a variable that can hold a secret');
      }
      const folder = BASH_FOLDERS.get(name);
      if (folder === undefined) word.dynamic = true;
      else word.text += folder;
      this.position += variable[0].length;
    } else if (this.at('${')) throw unsupported('a variable operation');
    else {
      word.text += '$';
      this.position++;
    }
  }
}

class PowerShellReader extends Reader {
  readAll(): void {
    for (;;) {
      const char = this.source[this.position];
      if (char === undefined) break;
      if (char === ' ' || char === '\t') this.position++;
      else if (this.at('`\n')) this.position += 2;
      else if (this.at('<#')) throw unsupported('a block comment');
      else if (char === '#') {
        const end = this.source.indexOf('\n', this.position);
        this.position = end < 0 ? this.source.length : end;
      } else if (char === '\n' || char === ';') {
        this.position++;
        this.finish();
      } else if (this.at('&&') || this.at('||')) {
        this.finish(char === '&' ? '&&' : '||');
        this.position += 2;
      } else if (char === '|') {
        this.position++;
        this.finish('|');
      } else if (char === '&') {
        if (isUsed(this.current)) throw unsupported('a background command');
        this.position++;
        if (!this.match(/^[ \t]*['"\w]/)) throw unsupported('this call');
      } else if (this.match(/^[\d*]?>/)) this.readRedirect();
      else this.addWord(this.readWord());
    }
    this.complete();
  }

  private addWord(word: Word): void {
    if (this.current.words.length === 0 && !word.quoted) {
      if (POWERSHELL_KEYWORDS.has(word.text.toLowerCase())) {
        throw unsupported(`the keyword ${word.text}`);
      }
    }
    if (word.text === '--%') throw unsupported('the operator --%');
    if (/^[–—―]/.test(word.text)) throw unsupported('a typographic dash');
    this.current.words.push(word);
  }

  private readRedirect(): void {
    const merge = this.match(/^[\d*]?>&\d/)?.[0];
    if (merge) {
      this.position += merge.length;
      return;
    }
    this.position += this.match(/^[\d*]?>>?[ \t]*/)?.[0].length ?? 1;
    const constant = this.match(/^\$null(?=[\s;|)]|$)/i)?.[0];
    if (constant) this.position += constant.length;
    else this.current.writes.push(this.readWord());
  }

  private readWord(): Word {
    const word = newWord();
    const start = this.position;
    const hereString = this.match(/^@(['"])[ \t]*\n/);
    if (hereString) {
      const quote = hereString[1] ?? '';
      const body = this.position + hereString[0].length;
      const end = this.source.indexOf(`\n${quote}@`, body - 1);
      if (end < 0) throw unsupported('an unclosed here-string');
      word.text = this.source.slice(body, Math.max(body, end));
      word.quoted = true;
      if (quote === '"' && /[$`]/.test(word.text)) {
        throw unsupported('a here-string with variables');
      }
      this.position = end + 3;
      return word;
    }
    for (;;) {
      const char = this.source[this.position];
      if (char === undefined || /[\s;|&<>]/.test(char)) break;
      if (char === "'" || char === '"') this.readQuotes(word, char);
      else if (char === '$') {
        const constant = POWERSHELL_CONSTANTS.exec(
          this.source.slice(this.position, this.position + 20),
        );
        if (!constant || word.text !== '') {
          throw unsupported('a PowerShell variable or expression');
        }
        word.text = constant[0];
        this.position += constant[0].length;
      } else if (char === '`') throw unsupported('a backtick');
      else if (/[(){}]/.test(char) || (/[[@]/.test(char) && !word.text)) {
        throw unsupported('a PowerShell expression or script block');
      } else {
        if (/[*?[]/.test(char)) word.glob = true;
        word.text += char;
        this.position++;
      }
    }
    if (this.position === start) throw unsupported('this redirection');
    return word;
  }

  private readQuotes(word: Word, quote: string): void {
    word.quoted = true;
    this.position++;
    for (;;) {
      const char = this.source[this.position];
      const next = this.source[this.position + 1] ?? '';
      if (char === undefined) throw unsupported('an unclosed quotation mark');
      if (char === quote) {
        this.position++;
        if (next !== quote) return;
        word.text += quote;
      } else if (quote === '"' && char === '$') {
        throw unsupported('a PowerShell variable or expression');
      } else if (quote === '"' && char === '`') {
        const escaped = POWERSHELL_ESCAPES.get(next);
        if (escaped === undefined) throw unsupported('this escape character');
        word.text += escaped;
        this.position++;
      } else word.text += char;
      this.position++;
    }
  }
}

/** Invisible or look-alike characters can hide what a command does. */
const HIDDEN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b-\u001f\u007f-\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\ufeff]/;

/** Lists every command, including those in substitutions and subshells. */
export function parseShell(source: string, dialect: Dialect): Command[] {
  const text =
    dialect === 'powershell' ? source.replaceAll('\r\n', '\n') : source;
  if (HIDDEN.test(text)) throw unsupported('a hidden or control character');
  if (dialect === 'powershell') {
    // PowerShell treats these characters like ' and ".
    if (/[\u2018-\u201e]/.test(text)) {
      throw unsupported('a typographic quotation mark');
    }
    const reader = new PowerShellReader(text);
    reader.readAll();
    return reader.commands;
  }
  const reader = new BashReader(text);
  reader.readList(0, false);
  return reader.commands;
}
