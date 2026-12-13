import type { Page } from 'playwright-core';
import { clickButton } from '../../src/browser/buttons.js';
import type { ButtonPattern } from '../../src/browser/buttons.js';

// The cart row helpers run in the page; here they run against a stand-in DOM.
export class FakeEl {
  parentElement: FakeEl | null = null;
  clicks = 0;
  disabled = false;
  checked = false;
  constructor(
    readonly tag: string,
    readonly attrs: Record<string, string> = {},
    readonly kids: Array<FakeEl | string> = [],
  ) {
    for (const k of kids) if (k instanceof FakeEl) k.parentElement = this;
    if (attrs.type === 'checkbox') this.checked = attrs.checked === 'true';
  }
  get textContent(): string {
    return this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join('');
  }
  get value(): string {
    return this.attrs.value ?? '';
  }
  set value(v: string) {
    this.attrs.value = v;
  }
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }
  click(): void {
    this.clicks++;
    if (this.attrs.type === 'checkbox') this.checked = !this.checked;
  }
  focus(): void {}
  select(): void {}
  private descendants(): FakeEl[] {
    const els = this.kids.filter((k): k is FakeEl => k instanceof FakeEl);
    return els.flatMap((k) => [k, ...k.descendants()]);
  }
  querySelectorAll(selector: string): FakeEl[] {
    if (selector.includes(',')) {
      // Selector list: union of each part's matches, in document order.
      const seen = new Set<FakeEl>();
      const out: FakeEl[] = [];
      for (const part of selector.split(',')) {
        for (const el of this.querySelectorAll(part.trim())) {
          if (!seen.has(el)) {
            seen.add(el);
            out.push(el);
          }
        }
      }
      return out.sort((a, b) => this.descendants().indexOf(a) - this.descendants().indexOf(b));
    }
    const parts = selector.trim().split(/\s+/);
    const wanted = parts.at(-1) ?? selector;
    const m = /^([a-z]+)(?:\[([a-z-]+)(?:(\^=|=)"([^"]*)")?\])?$/.exec(wanted);
    const attrOnly = /^\[([a-z-]+)(?:(\^=|=)"([^"]*)")?\]$/.exec(wanted);
    const matches = (k: FakeEl): boolean => {
      if (!m) {
        if (attrOnly) {
          const actual = k.getAttribute(attrOnly[1]);
          if (actual === null) return false;
          if (attrOnly[2] === '^=') return actual.startsWith(attrOnly[3] ?? '');
          if (attrOnly[2] === '=') return actual === attrOnly[3];
          return true;
        }
        return k.tag === wanted;
      }
      const [, tag, attr, op, val] = m;
      if (k.tag !== tag) return false;
      if (!attr) return true;
      const actual = k.getAttribute(attr);
      if (actual === null) return false;
      if (op === '^=') return actual.startsWith(val ?? '');
      if (op === '=') return actual === val;
      return true;
    };
    if (parts.length > 1) {
      // Descendant combinator (e.g. "svg path"): any descendant matching the
      // last part under an ancestor matching the first part.
      const firstTag = parts[0];
      return this.descendants().filter(
        (k) =>
          matches(k) &&
          k.parentElement !== null &&
          [...ancestors(k)].some((a) => a.tag === firstTag),
      );
    }
    return this.descendants().filter(matches);
  }
  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function ancestors(el: FakeEl): FakeEl[] {
  const out: FakeEl[] = [];
  let node: FakeEl | null = el.parentElement;
  while (node) {
    out.push(node);
    node = node.parentElement;
  }
  return out;
}

const svgPath = (d: string) => new FakeEl('svg', {}, [new FakeEl('path', { d })]);

export function fakeCartRow(name: string, opts: { ticked?: boolean; quantity?: number } = {}) {
  const box = new FakeEl('input', {
    type: 'checkbox',
    ...(opts.ticked ? { checked: 'true' } : {}),
  });
  const qty = new FakeEl('input', { type: 'number', value: String(opts.quantity ?? 1) });
  const minus = new FakeEl('button', {}, [svgPath('M17.41 12.5H6.75c-.41 0-.75.34-.75.75')]);
  const plus = new FakeEl('button', {}, [svgPath('M12.75 6.67a.75.75 0 1 0-1.5 0')]);
  const trash = new FakeEl('button', {}, [svgPath('M20 5.25h-5.24a.7.7 0 0 0-.7-.7')]);
  const row = new FakeEl('div', {}, [
    new FakeEl('div', {}, [box]),
    new FakeEl('div', {}, [new FakeEl('span', {}, [name])]),
    new FakeEl('div', {}, [minus, qty, plus]),
    trash,
  ]);
  return { row, box, qty, minus, plus, trash };
}

/** Install rows as the document body and return a Page stand-in for evaluate calls. */
export function inFakeCart(rows: FakeEl[]): Page {
  const g = globalThis as { document?: unknown };
  const body = new FakeEl('body', {}, rows);
  g.document = { body, querySelectorAll: (s: string) => body.querySelectorAll(s) };
  const page = {
    evaluate: (fn: (arg: unknown) => unknown, arg?: unknown) => fn(arg),
  };
  return page as unknown as Page;
}

export function clearFakeCart(): void {
  delete (globalThis as { document?: unknown }).document;
}

// clickButton's matcher runs in the page; here it runs against a stand-in DOM.
export function fakeButton(text: string, attrs: Record<string, string> = {}, disabled = false) {
  return {
    textContent: text,
    disabled,
    clicks: 0,
    getAttribute: (name: string) => attrs[name] ?? null,
    click() {
      this.clicks++;
    },
  };
}

export async function clickIn(buttons: ReturnType<typeof fakeButton>[], pattern: ButtonPattern) {
  const g = globalThis as { document?: unknown };
  g.document = { querySelectorAll: () => buttons };
  const page = { evaluate: (fn: (arg: unknown) => unknown, arg: unknown) => fn(arg) };
  try {
    return await clickButton(page as unknown as Page, pattern);
  } finally {
    delete g.document;
  }
}
