/** A canvas and a DOM for node tests: records every drawing call and refuses a number that is not finite. Test use only. */
export interface Call { name: string; args: unknown[] }

export function standInContext(calls: Call[] = [], canvas?: object) {
  const state: Record<string | symbol, unknown> = canvas ? { canvas } : {};
  const checked = (name: string, args: unknown[]) => {
    for (const a of args) if (typeof a === "number" && !Number.isFinite(a)) throw new Error(`${name} got ${a}`);
    calls.push({ name, args });
  };
  return new Proxy(state, {
    get(_t, name) {
      if (name in state) return state[name];
      if (name === "createImageData") return (w: number, h: number) => (checked(name, [w, h]), { data: new Uint8ClampedArray(w * h * 4) });
      if (name === "getImageData") return (x: number, y: number, w: number, h: number) => (checked(name, [x, y, w, h]), { data: new Uint8ClampedArray(w * h * 4) });
      if (name === "createPattern") return (...args: unknown[]) => (checked(name, args), {});
      if (name === "measureText") return (s: string) => ({ width: s.length * 20 });
      if (name === "createLinearGradient" || name === "createRadialGradient")
        return (...args: unknown[]) => (checked(String(name), args), { addColorStop: () => {} });
      return (...args: unknown[]) => checked(String(name), args);
    },
    set(_t, name, value) {
      checked(`set ${String(name)}`, [value]);
      state[name] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

export function standInDom() {
  const children: StandInElement[] = [];
  const made: StandInElement[] = [];
  const animations: { el: StandInElement; frames: unknown; live: boolean }[] = [];
  class StandInElement {
    width = 0;
    height = 0;
    style: Record<string, string> = {};
    calls: Call[] = [];
    layer = "";
    setAttribute(name: string, value: string) {
      if (name === "data-layer") this.layer = value;
    }
    getContext() {
      return standInContext(this.calls, this);
    }
    animate(frames: unknown) {
      const a = { el: this as StandInElement, frames, live: true, cancel: () => void (a.live = false), onfinish: null as null | (() => void) };
      animations.push(a);
      return a;
    }
    remove() {
      const i = children.indexOf(this);
      if (i >= 0) children.splice(i, 1);
    }
  }
  const root = {
    dataset: {} as Record<string, string>,
    insertBefore(el: StandInElement, next: StandInElement | null) {
      children.splice(next ? children.indexOf(next) : children.length, 0, el);
    },
  };
  const doc = {
    createElement() {
      const el = new StandInElement();
      made.push(el);
      return el;
    },
  };
  return { root, doc, children, made, animations };
}

export function standInPath2D() {
  (globalThis as { Path2D?: unknown }).Path2D ??= class {
    constructor(_d?: string) {}
  };
}
