// Where the open panel's keys are, in one place.
//
// In Pi's fullscreen mode the keys follow Pi's focus. The panel has the keys exactly while Pi's focus is on the panel's
// current, mounted widget; Pi's prompt has them while Pi's focus is on Pi's editor; any other component that holds
// Pi's focus, such as another package's dialog, has them then. So a left click on the prompt, which gives Pi's editor
// the focus, moves the keys there, as ↓ from the panel's last row does, and a dialog that takes Pi's focus takes the
// keys and gives them back when it gives the focus back.
//
// The panel takes Pi's focus only from Pi's prompt, or when the person acts on the panel: a press on it, ↑ from a
// one-line prompt, or the bring-back key. It gives the focus back only to Pi's prompt. Each opening of a panel makes a
// new machine, which may open while a dialog holds Pi's focus and never see the prompt with it, so the machine finds
// Pi's prompt in Pi's component tree whenever the prompt it last saw is not on screen. When Pi calls the widget's
// factory again, the focus moves from the old widget to the new one and nothing else changes. A widget the panel no
// longer uses never keeps Pi's focus: when Pi gives it back to one (an overlay that closes restores the focus it took),
// it goes on to the current widget, or to Pi's prompt.
//
// In Pi's regular mode no click reaches Pi and the panel leaves Pi's focus alone: it keeps the keys itself, as a flag
// that ↓, ↑ and the bring-back key move.

/** Pi's fullscreen interface carries this mark; only there do mouse clicks reach Pi. */
export const VIEWPORT_MARK = Symbol.for("@earendil-works/pi-tui/viewport");

/** Pi's prompt: its editor, or a custom editor, which has the editor's text. @param {any} component */
const isPrompt = (component) =>
  Boolean(component) && typeof component.getText === "function" && typeof component.setText === "function";

/**
 * @typedef {{ getFocusedComponent?: () => any, setFocus?: (component: any) => void, isComponentMounted?: (component:
 *   any) => boolean, getMountedRoots?: () => any[], children?: any[], [VIEWPORT_MARK]?: boolean }} FocusTui
 */

/** How many components a search of Pi's tree looks at, at most. */
const SEARCH_LIMIT = 20_000;

/** Whether Pi's interface moves focus on clicks: its fullscreen mode, with a focus to read and set. @param {any} tui */
const followsFocus = (tui) =>
  tui?.[VIEWPORT_MARK] === true && typeof tui.getFocusedComponent === "function" && typeof tui.setFocus === "function";

export class PanelFocus {
  /** @param {{ changed?: () => void }} [o] changed: the keys moved, so the panel redraws its key row. */
  constructor({ changed } = {}) {
    this.changed = changed ?? (() => {});
    /** @type {FocusTui | undefined} */
    this.tui = undefined;
    /** The widget the panel draws in now. @type {any} */
    this.widget = undefined;
    /** Widgets the panel no longer uses. @type {WeakSet<object>} */
    this.retired = new WeakSet();
    /** Pi's prompt, as last seen with Pi's focus. @type {any} */
    this.prompt = undefined;
    /** What had Pi's focus when the panel last took it, when that was not the panel. @type {any} */
    this.from = undefined;
    /** The person asked for this panel with the bring-back key: its first mount takes the focus from anything. */
    this.asked = false;
    /** Regular mode: whether the panel has the keys. */
    this.keys = true;
    this.ended = false;
  }

  /** Whether Pi's focus decides the keys: Pi's fullscreen mode. */
  get following() {
    return followsFocus(this.tui);
  }

  /** @private */
  focused() {
    try {
      return this.tui?.getFocusedComponent?.();
    } catch {
      return undefined;
    }
  }

  /** @private @param {any} component */
  focus(component) {
    try {
      this.tui?.setFocus?.(component);
    } catch {
      // a replaced interface: the keys stay where they are
    }
  }

  /** @private Whether a component is still on screen. @param {any} component */
  mounted(component) {
    if (!component || this.retired.has(component)) return false;
    try {
      return this.tui?.isComponentMounted ? this.tui.isComponentMounted(component) : true;
    } catch {
      return true;
    }
  }

  /**
   * @private Pi's prompt in Pi's component tree, searched from the bottom of the screen up, where the editor is, so
   * the conversation above it is rarely walked. Undefined when a dialog is shown in the prompt's place.
   */
  findPrompt() {
    let roots;
    try {
      roots = this.tui?.getMountedRoots?.() ?? this.tui?.children;
    } catch {
      return undefined;
    }
    const stack = Array.isArray(roots) ? [...roots] : [];
    for (let seen = 0; stack.length > 0 && seen < SEARCH_LIMIT; seen++) {
      const component = stack.pop();
      if (!component || component === this.widget || this.retired.has(component)) continue;
      if (isPrompt(component)) return component;
      // Children are pushed in order, so the last child, the lowest on screen, is looked at first.
      if (Array.isArray(component.children)) stack.push(...component.children);
    }
    return undefined;
  }

  /** @private Pi's prompt on screen now: the one last seen, or the one Pi's tree holds. */
  livePrompt() {
    if (this.mounted(this.prompt)) return this.prompt;
    const found = this.findPrompt();
    if (found) this.prompt = found;
    return found;
  }

  /**
   * @private Where Pi's focus goes back to from the panel: Pi's prompt whenever it is on screen. When it is not (a
   * dialog shown in its place), what had the focus when the panel took it, if that is on screen; otherwise Pi's prompt
   * as last seen, which Pi shows again when that dialog closes, or nothing, so the focus stays where it is rather than
   * on a component that is gone.
   */
  back() {
    const prompt = this.livePrompt();
    if (prompt) return prompt;
    if (this.from !== this.widget && this.mounted(this.from)) return this.from;
    return this.prompt;
  }

  /** @private The panel takes Pi's focus, remembering what had it. */
  grab() {
    const now = this.focused();
    if (now === this.widget) return;
    if (isPrompt(now)) this.prompt = now;
    if (now && !this.retired.has(now)) this.from = now;
    this.focus(this.widget);
  }

  /** Where the keys are: on the panel, in Pi's prompt, or with another component. @returns {"panel" | "prompt" | "other"} */
  where() {
    if (this.ended) return "other";
    if (!this.following) return this.keys ? "panel" : "prompt";
    const now = this.focused();
    if (now && now === this.widget) return "panel";
    if (isPrompt(now)) {
      this.prompt = now;
      return "prompt";
    }
    return "other";
  }

  /** Whether Pi's prompt shows its list of completions, in which the arrows move. */
  get completing() {
    try {
      return this.livePrompt()?.isShowingAutocomplete?.() === true;
    } catch {
      return false;
    }
  }

  /** Whether the panel acts on keys now. */
  get hasKeys() {
    return this.where() === "panel";
  }

  /**
   * The widget's factory ran: the first time when the panel opens, again when Pi makes the widget again. The first
   * mount takes Pi's focus from Pi's prompt; a later one moves the focus from the old widget, if it had it, to this one.
   * @param {object} widget the component the factory returns, which gains `focused` and `handleInput`
   * @param {unknown} tui the interface the factory was given
   */
  mount(widget, tui) {
    if (this.ended) return;
    const old = this.widget;
    const was = old === undefined ? undefined : this.where();
    if (old) this.retired.add(old);
    const moved = this.tui !== tui;
    this.tui = /** @type {FocusTui} */ (tui);
    this.widget = widget;
    this.attach(widget);
    // On another interface, Pi's prompt and the component the focus came from are whatever that interface shows.
    if (moved && !this.mounted(this.prompt)) this.prompt = undefined;
    if (moved && !this.mounted(this.from)) this.from = undefined;
    if (old === undefined) {
      // Each opening learns Pi's prompt from Pi, even when a dialog has Pi's focus now.
      if (this.following) this.livePrompt();
      if (this.following && (this.asked || isPrompt(this.focused()))) this.grab();
      return;
    }
    // The keys stay where they were: on the panel, now its new widget, or away from it.
    if (!this.following) this.keys = was === "panel";
    else if (was === "panel") this.focus(widget);
  }

  /** @private Gives the widget what Pi expects of a component that takes focus. @param {any} widget */
  attach(widget) {
    let has = false;
    Object.defineProperty(widget, "focused", {
      configurable: true,
      get: () => has,
      set: (value) => {
        has = Boolean(value);
        if (has && this.retired.has(widget)) {
          // A widget the panel no longer uses got Pi's focus back, as from an overlay that closed.
          queueMicrotask(() => {
            if (!has || this.focused() !== widget) return;
            const next = !this.ended && this.widget ? this.widget : this.back();
            if (next) this.focus(next);
          });
          return;
        }
        if (widget === this.widget) queueMicrotask(() => this.changed());
      },
    });
    // Input Pi gives the widget while it has the focus, such as Ctrl+C, which the panel leaves to Pi, goes to Pi's prompt.
    widget.handleInput = (/** @type {string} */ data) => {
      this.back()?.handleInput?.(data);
    };
  }

  /** The person moves the keys to the panel: ↑ from a one-line prompt, or the bring-back key, while in the prompt. */
  take() {
    if (this.ended) return;
    if (!this.following) {
      this.keys = true;
      return;
    }
    this.grab();
  }

  /**
   * Types text into what has Pi's focus, one character at a time, as Pi does: Pi's prompt, or the dialog shown in its
   * place. False when nothing there takes keys.
   * @param {string} text
   */
  type(text) {
    const to = this.focused();
    if (typeof to?.handleInput !== "function") return false;
    for (const character of text) to.handleInput(character);
    return true;
  }

  /** ↓ from the panel's last row: the keys go to Pi's prompt. */
  toPrompt() {
    if (this.ended) return;
    if (!this.following) {
      this.keys = false;
      return;
    }
    const to = this.back();
    if (this.focused() === this.widget && to) this.focus(to);
  }

  /**
   * A left press on the panel. Pi gives the widget the focus itself when the press asks for it; this remembers Pi's
   * prompt first, when it had the focus. In regular mode the panel takes the keys.
   */
  pressed() {
    if (this.ended) return;
    if (!this.following) {
      this.keys = true;
      return;
    }
    const now = this.focused();
    if (isPrompt(now)) this.prompt = now;
    if (now && now !== this.widget && !this.retired.has(now)) this.from = now;
  }

  /** The panel ended (answered, closed, set aside) or the instance stopped: Pi's focus goes back to Pi's prompt. */
  end() {
    if (this.ended) return;
    const holds = this.following && this.widget !== undefined && this.focused() === this.widget;
    if (this.widget) this.retired.add(this.widget);
    this.ended = true;
    const to = this.back();
    if (holds && to) this.focus(to);
  }
}
