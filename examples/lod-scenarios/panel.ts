// The side panel's parts: sections, text, live values and controls

export const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tag);
  element.className = className;
  element.append(...children);
  return element;
};

// Text whose `quoted` parts are code
export const rich = (text: string): (Node | string)[] =>
  text.split("`").map((part, i) => (i % 2 ? el("code", "", part) : part));

// Sets an element's text only when it differs, so a selection survives
export const put = (element: Element, text: string) => {
  if (element.textContent !== text) {
    element.textContent = text;
  }
};

export const count = (value: number) => Math.round(value).toLocaleString();

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export function section(panel: HTMLElement, title: string, open = true) {
  const body = el("div", "body");
  const details = el("details", "", el("summary", "", title), body);
  details.open = open;
  panel.append(details);
  return body;
}

export const text = (parent: HTMLElement, words: string, className = "") =>
  parent.appendChild(el("p", className, ...rich(words)));

export const list = (parent: HTMLElement, items: string[]) =>
  parent.appendChild(
    el("ul", "", ...items.map((item) => el("li", "", ...rich(item)))),
  );

// A titled block, its title in a color
export function card(parent: HTMLElement, title: string, color = "") {
  const heading = el("h4", "", ...rich(title));
  heading.style.color = color;
  return parent.appendChild(el("div", "card", heading));
}

// A row of named values, each explained by its tooltip
export function stats<Name extends string>(
  parent: HTMLElement,
  names: Record<Name, string>,
): (values: Partial<Record<Name, string | number>>) => void {
  const row = parent.appendChild(el("div", "stats"));
  const cells = new Map<string, HTMLElement>();
  for (const [name, title] of Object.entries<string>(names)) {
    const value = el("b");
    const cell = el("span", "", `${name} `, value);
    cell.title = title;
    row.append(cell);
    cells.set(name, value);
  }
  return (values) => {
    for (const [name, value] of Object.entries(values)) {
      put(
        cells.get(name)!,
        typeof value === "number" ? count(value) : String(value),
      );
    }
  };
}

// A bar of colored parts that share its width
export function meter(parent: HTMLElement, colors: string[]) {
  const bar = parent.appendChild(el("div", "meter"));
  const parts = colors.map((color) => {
    const part = bar.appendChild(el("span"));
    part.style.background = color;
    return part;
  });
  return (values: number[], total: number) =>
    parts.forEach((part, i) => {
      part.style.width = `${(100 * values[i]) / Math.max(total, 1)}%`;
    });
}

// The last minute of a value, sampled four times a second, as a line
export function spark(parent: HTMLElement, color: string, title: string) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = parent.appendChild(document.createElementNS(NS, "svg"));
  svg.setAttribute("class", "spark");
  svg.setAttribute("viewBox", "0 0 240 24");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.appendChild(document.createElementNS(NS, "title")).textContent = title;
  const line = svg.appendChild(document.createElementNS(NS, "polyline"));
  line.setAttribute("stroke", color);
  const values: number[] = [];
  return (value: number, top: number) => {
    values.push(value);
    if (values.length > 240) {
      values.shift();
    }
    const most = Math.max(top, ...values, 1);
    line.setAttribute(
      "points",
      values
        .map(
          (each, i) =>
            `${240 - values.length + i},${(23 - (22 * each) / most).toFixed(1)}`,
        )
        .join(" "),
    );
  };
}

function control(
  parent: HTMLElement,
  label: string,
  help: string | undefined,
  ...inputs: HTMLElement[]
) {
  const row = el("label", "control", el("span", "name", label), ...inputs);
  parent.append(row);
  if (help) {
    parent.append(el("p", "help", ...rich(help)));
  }
  return row;
}

export interface RangeOptions {
  min: number;
  max: number;
  value: number;
  step?: number;
  // The slider moves by factors
  log?: boolean;
  format?: (value: number) => string;
  help?: string;
}

export function range(
  parent: HTMLElement,
  label: string,
  { min, max, value, step, log = false, format, help }: RangeOptions,
  onInput: (value: number) => void,
) {
  const to = (v: number) => (log ? Math.log(v) : v);
  const from = (v: number) => {
    const raw = log ? Math.exp(v) : v;
    return step ? Math.round(raw / step) * step : raw;
  };
  const show = (v: number) =>
    format ? format(v) : String(Number(v.toPrecision(3)));
  const input = el("input");
  input.type = "range";
  input.min = String(to(min));
  input.max = String(to(max));
  input.step = log || !step ? "any" : String(step);
  input.value = String(to(value));
  const shown = el("output", "", show(value));
  input.oninput = () => {
    const next = clamp(from(Number(input.value)), min, max);
    put(shown, show(next));
    onInput(next);
  };
  // Keys go back to the cameras
  input.onchange = () => input.blur();
  control(parent, label, help, input, shown);
  return (next: number) => {
    input.value = String(to(next));
    put(shown, show(next));
  };
}

export function toggle(
  parent: HTMLElement,
  label: string,
  { value, help }: { value: boolean; help?: string },
  onChange: (value: boolean) => void,
) {
  const input = el("input");
  input.type = "checkbox";
  input.checked = value;
  input.onchange = () => {
    onChange(input.checked);
    input.blur();
  };
  control(parent, label, help, input);
  return (next: boolean) => (input.checked = next);
}

export function choice<Value extends string>(
  parent: HTMLElement,
  label: string,
  values: readonly Value[],
  { value, help }: { value: Value; help?: string },
  onChange: (value: Value) => void,
) {
  const buttons = values.map((each) => {
    const button = el("button", each === value ? "active" : "", each);
    button.type = "button";
    button.onclick = () => {
      set(each);
      onChange(each);
      button.blur();
    };
    return button;
  });
  const set = (next: Value) =>
    buttons.forEach((button, i) =>
      button.classList.toggle("active", values[i] === next),
    );
  control(parent, label, help, el("span", "choice", ...buttons));
  return set;
}

export function action(
  parent: HTMLElement,
  label: string,
  onClick: () => void,
  title = "",
) {
  const button = el("button", "", label);
  button.type = "button";
  button.title = title;
  button.onclick = () => {
    onClick();
    button.blur();
  };
  parent.append(button);
  return button;
}

// A number typed in, read when the page asks
export function field(
  parent: HTMLElement,
  label: string,
  { value, min, help }: { value: number; min: number; help?: string },
) {
  const input = el("input");
  input.type = "number";
  input.min = String(min);
  input.value = String(value);
  control(parent, label, help, input);
  return () => Math.max(min, Number(input.value) || value);
}

// Lines of what happened, the newest first
export function log(parent: HTMLElement, lines = 60) {
  const box = parent.appendChild(el("div", "log"));
  const start = performance.now();
  return (words: string) => {
    const seconds = ((performance.now() - start) / 1000).toFixed(1);
    box.prepend(el("div", "", el("i", "", `${seconds}s`), " ", ...rich(words)));
    while (box.childElementCount > lines) {
      box.lastElementChild!.remove();
    }
  };
}
