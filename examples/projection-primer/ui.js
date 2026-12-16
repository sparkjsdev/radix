// The flat layer: a heading, a sentence, a line of code, chips, progress dots and
// the way on, laid out for a tall or a wide screen as elements of the stage's UI
// pool, with a hidden copy in the page for screen readers and keyboards
import { glassRows } from "./glass.js";
import {
  MONO,
  codeRows,
  rasterRows,
  textRows,
            
                 
} from "./glyphs.js";
                                                                      
                                                 
import { Spring } from "./spring.js";
                                              
import { hsl,          } from "./subjects.js";

                           
             
                
                                                              
                
                           
                
                                                                                
                   
 

// A value to drag, 0 to 1, with a word at either end of its rail
                             
             
                                  
               
                
                
                 
 

                         
                                   
                
                
              
                  
                                           
                  
                
                    
                                         
                  
                                                             
                
                                                     
                  
                                        
               
                      
                                   
                    
                                                                
                      
                                                                 
                                                     
 

                         
                
                 
                                                                      
                
              
                                                                    
                                               
 

// Something to tap, in the stage's units from the top left, with the elements that move with it
                         
                                                              
             
                
            
            
            
            
                 
 

                        
             
                
                 
 

// A small picture in a box of 14 units, drawn in a tile before its text
                       
               
                                                         
 

                     
                     
                 
              
                  
 

const css = ([r, g, b]     ) =>
  `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`;
const CHIP_HEIGHT = 36;
const SLIDER_HEIGHT = 30;
// The space around a chip's label, and less of it, tried in turn when a row of chips is too long
const CHIP_PADS = [26, 22, 18, 14];
// The least height of the stage in a tall window, in units
const LEAST_STAGE = 200;

export class Ui {
  layout         = {
    width: 0,
    height: 0,
    wide: false,
    stage: { x: 0, y: 0, w: 1, h: 1 },
  };
  screen         ;
  targets           = [];
  // Called by the hidden copy's buttons, and by its slider with a value of 0 to 1
  onAction                           ;
  onSlide                                          ;

                   stage       ;
                   blocks = new Map               ();
                   chips = new Map                   ();
          density = 0;
          shrinks = 0;
          thins = 0;
  // Targets a lesson made of its own elements, for the layout under way
          added           = [];
  // The hidden copy's elements. They stay, so that a screen reader hears the sentence change and the focus keeps its place.
                   copied         
                                                           
               
   ;
  // What the copy's controls were made from, and its slider
          controlsKey = "";
          range                   ;

  constructor(stage       , mirror             ) {
    this.stage = stage;
    const make = (tag        ) => document.createElement(tag);
    this.copied = {
      heading: make("h1"),
      caption: make("p"),
      code: make("pre"),
      prompt: make("p"),
      controls: make("div"),
    };
    this.copied.caption.setAttribute("aria-live", "polite");
    mirror.replaceChildren(...Object.values(this.copied));
  }

  // The same text gives the same rows, so an element that keeps its text keeps its splats
          block(key        , make             ) {
    let block = this.blocks.get(key);
    if (!block) {
      if (this.blocks.size > 400) {
        this.blocks.clear();
      }
      block = make();
      this.blocks.set(key, block);
    }
    return block;
  }

  text(text        , style           )        {
    const density = this.stage.density;
    return this.block(`t|${text}|${JSON.stringify(style)}`, () =>
      textRows(text, style, { density, sigma: 0.5 }),
    );
  }

  code(code        , size        , maxWidth        )        {
    const density = this.stage.density;
    return this.block(`c|${code}|${size}|${Math.round(maxWidth)}`, () =>
      codeRows(code, size, maxWidth, { density, sigma: 0.5 }),
    );
  }

  // A chip of glass behind the text, which a chip's look colors
          pill(width        , height        )        {
    return this.block(`p|${width}|${height}`, () => ({
      width,
      height,
      rows: glassRows(width, height),
    }));
  }

  // A dark veil behind the text that fades out toward the stage, so text reads over a subject zoomed past its place
          veil(
    width        ,
    height        ,
    fade        ,
    toward                         ,
  )        {
    return this.block(`v|${width}|${height}|${fade}|${toward}`, () => ({
      width,
      height,
      rows: rasterRows(
        width,
        height,
        (g) => {
          const shade =
            toward === "right"
              ? g.createLinearGradient(0, 0, width, 0)
              : toward === "down"
                ? g.createLinearGradient(0, 0, 0, height)
                : g.createLinearGradient(0, height, 0, 0);
          const length = toward === "right" ? width : height;
          shade.addColorStop(0, "rgb(5 4 11 / 0.84)");
          shade.addColorStop(
            Math.max(0, 1 - fade / length),
            "rgb(5 4 11 / 0.84)",
          );
          shade.addColorStop(1, "rgb(5 4 11 / 0)");
          g.fillStyle = shade;
          g.fillRect(0, 0, width, height);
        },
        { density: 1 / 12, sigma: 0.5, z: -3 },
      ),
    }));
  }

  // A small filled circle
  dot(radius        , color = "#ffffff")        {
    const size = radius * 2 + 2;
    return this.block(`d|${radius}|${color}`, () => ({
      width: size,
      height: size,
      rows: rasterRows(
        size,
        size,
        (g) => {
          g.fillStyle = color;
          g.beginPath();
          g.arc(size / 2, size / 2, radius, 0, Math.PI * 2);
          g.fill();
        },
        { density: this.stage.density, sigma: 0.5 },
      ),
    }));
  }

  // A slider's rail and its knob
          rail(width        )        {
    return this.block(`r|${width}`, () => ({
      width,
      height: 4,
      rows: rasterRows(
        width,
        4,
        (g) => {
          g.fillStyle = "rgb(255 255 255 / 0.34)";
          g.beginPath();
          g.roundRect(0, 0.5, width, 3, 1.5);
          g.fill();
        },
        { density: Math.min(2, this.stage.density), sigma: 0.5, z: -0.5 },
      ),
    }));
  }

          knob(color        )        {
    return this.block(`k|${color}`, () => ({
      width: 20,
      height: 20,
      rows: rasterRows(
        20,
        20,
        (g) => {
          g.fillStyle = color;
          g.beginPath();
          g.arc(10, 10, 8.5, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = "#14101f";
          g.beginPath();
          g.arc(10, 10, 3, 0, Math.PI * 2);
          g.fill();
        },
        { density: this.stage.density, sigma: 0.5, z: 1 },
      ),
    }));
  }

  // A small outlined label, with a picture before its text when it has one
  tile(text        , color        , size = 11, icon       )        {
    return this.block(`l|${text}|${color}|${size}|${icon?.name ?? ""}`, () => {
      const density = this.stage.density;
      const label = textRows(
        text,
        { size, font: MONO, color },
        { density, sigma: 0.5 },
      );
      const lead = icon ? 18 : 0;
      const width = Math.ceil((label.width + 14 + lead) / 2) * 2;
      const box = (g                          ) => {
        g.beginPath();
        g.roundRect(1, 1, width - 2, 22, 7);
      };
      // The tint takes few splats, the outline one per pixel
      const rows = rasterRows(
        width,
        24,
        (g) => {
          box(g);
          g.fillStyle = color;
          g.fill();
        },
        { density: 0.5, sigma: 0.5, z: -0.5, opacity: 0.16 },
      );
      rasterRows(
        width,
        24,
        (g) => {
          box(g);
          g.strokeStyle = color;
          g.lineWidth = 1;
          g.stroke();
        },
        { density, sigma: 0.5, z: -0.5, opacity: 0.8 },
        rows,
      );
      if (icon) {
        rows.add(
          rasterRows(14, 14, (g) => icon.draw(g, color), {
            density,
            sigma: 0.5,
          }),
          14 - width / 2,
        );
      }
      return { rows: rows.add(label.rows, lead / 2), width, height: 24 };
    });
  }

  // An outlined, faintly tinted box behind a group of labels
  panel(width        , height        , color        )        {
    return this.block(`b|${width}|${height}|${color}`, () => {
      const box = (g                          ) => {
        g.beginPath();
        g.roundRect(1, 1, width - 2, height - 2, 10);
      };
      const rows = rasterRows(
        width,
        height,
        (g) => {
          box(g);
          g.fillStyle = color;
          g.fill();
        },
        { density: 0.25, sigma: 0.5, z: -1, opacity: 0.1 },
      );
      rasterRows(
        width,
        height,
        (g) => {
          box(g);
          g.strokeStyle = color;
          g.lineWidth = 1;
          g.stroke();
        },
        {
          density: Math.min(2, this.stage.density),
          sigma: 0.5,
          z: -1,
          opacity: 0.45,
        },
        rows,
      );
      return { rows, width, height };
    });
  }

  // An element at a place in units from the top left, on the text's raster
  place(
    key        ,
    block       ,
    x        ,
    y        ,
    more                       = {},
  )              {
    const d = this.stage.density;
    return {
      key,
      rows: block.rows,
      x: Math.round(x * d) / d,
      y: -Math.round(y * d) / d,
      width: block.width,
      height: block.height,
      ...more,
    };
  }

  // Makes an element of a lesson's own something to tap, which its chip() then gets by id
  button(spec             , id        , label        ) {
    this.added.push({
      kind: "chip",
      id,
      label,
      x: spec.x ?? 0,
      y: -(spec.y ?? 0),
      w: spec.width ?? 0,
      h: spec.height ?? 0,
      keys: [spec.key],
    });
    return spec;
  }

  // Moves the slider's knob to a value of 0 to 1
  slide(value        ) {
    const rail = this.layout.slider;
    if (rail) {
      this.stage.uiPool.element("slider:knob")?.x.set(rail.x + rail.w * value);
    }
    const copy = String(Math.round(value * 100));
    if (this.range && this.range.value !== copy) {
      this.range.value = copy;
    }
  }

          chip(id        , color     , lit         ) {
    let state = this.chips.get(id);
    if (!state) {
      const look           = { color, lit: lit ? 1 : 0, pressed: 0 };
      state = {
        object: { projectionData: look },
        look,
        lit: new Spring(lit ? 1 : 0, 300, 24),
        pressed: new Spring(0, 400, 26),
      };
      this.chips.set(id, state);
    }
    state.look.color = color;
    state.lit.target = lit ? 1 : 0;
    return state;
  }

  show(screen        , style             = {}) {
    this.screen = screen;
    const { width: W, height: H, wide, low } = this.stage;
    // Text made for another window size has another raster
    if (this.density !== this.stage.density) {
      this.density = this.stage.density;
      this.blocks.clear();
    }
    const align = wide ? "left" : "center";
    const left = wide ? Math.round(Math.min(64, W * 0.045)) : 0;
    // A low window's column is wider, so its text takes fewer lines
    const column = low
      ? Math.round(Math.min(560, W * 0.52))
      : wide
        ? Math.round(Math.max(360, Math.min(480, W * 0.38)))
        : W;
    const textWidth = wide ? column : Math.min(W - 32, 540);
    // The middle of something w wide, in the column
    const mid = (w        ) => (wide ? left + w / 2 : W / 2);

    const accent = css(hsl(screen.hue, 1, 0.78));
    const chipColor = hsl(screen.hue, 0.78, 0.58);
    const specs                = [];
    const fills                = [];
    const targets           = [];

    const addChip = (
      kind                ,
      id        ,
      label        ,
      lit         ,
      x        ,
      y        ,
      block       ,
      color = chipColor,
      name = label,
      pad = CHIP_PADS[0],
    ) => {
      const width = Math.max(44, block.width + pad);
      const pill = this.pill(Math.round(width / 2) * 2, CHIP_HEIGHT);
      const keys = [`chip:${id}:label`, `chip:${id}:fill`];
      specs.push(this.place(keys[0], block, x, y, { from: { scale: 0.5 } }));
      fills.push(
        this.place(keys[1], pill, x, y, {
          from: { scale: 0.5 },
          object: this.chip(id, color, lit).object,
        }),
      );
      targets.push({
        kind,
        id,
        label: name,
        x,
        y,
        w: width,
        h: CHIP_HEIGHT,
        keys,
      });
    };
    const chipLabel = (label        ) =>
      this.text(label, { size: 14, weight: 650 });
    const widthOf = (label        , pad = CHIP_PADS[0]) =>
      Math.max(44, chipLabel(label).width + pad);
    const actionColor = hsl(screen.hue + 150, 0.8, 0.62);

    // Chips in rows no wider than the text, or than a tall window. A row that is a little
    // too long gets less space around its labels, where it then fits in one.
    const rowLimit = wide ? textWidth : W - 16;
    const rowOf = (pad        ) =>
      screen.chips.reduce((sum, chip) => sum + widthOf(chip.label, pad), 0) +
      (screen.chips.length - 1) * 8;
    const pad =
      CHIP_PADS.find((each) => rowOf(each) <= rowLimit) ?? CHIP_PADS[0];
    const rows               = [[]];
    let rowWidth = 0;
    for (const chip of screen.chips) {
      const width = widthOf(chip.label, pad);
      if (rows.at(-1) .length > 0 && rowWidth + 8 + width > rowLimit) {
        rows.push([]);
        rowWidth = 0;
      }
      rowWidth += (rows.at(-1) .length > 0 ? 8 : 0) + width;
      rows.at(-1) .push(chip);
    }
    const prompt =
      screen.prompt && screen.chips.length > 0
        ? this.text(screen.prompt, {
            size: 13,
            lineHeight: 17,
            color: "#cdc8ea",
            align,
            maxWidth: rowLimit,
          })
        : undefined;
    const promptHeight = prompt ? prompt.height + 7 : 0;
    const chipsHeight =
      screen.chips.length > 0
        ? promptHeight + rows.length * CHIP_HEIGHT + (rows.length - 1) * 8
        : 0;
    const placeChips = (from        ) => {
      if (prompt) {
        specs.push(
          this.place(
            "prompt",
            prompt,
            wide ? left + prompt.width / 2 : W / 2,
            from + prompt.height / 2,
          ),
        );
      }
      const top = from + promptHeight;
      rows.forEach((row, r) => {
        const total =
          row.reduce((sum, chip) => sum + widthOf(chip.label, pad), 0) +
          (row.length - 1) * 8;
        let x = wide ? left : (W - total) / 2;
        for (const chip of row) {
          const width = widthOf(chip.label, pad);
          addChip(
            "chip",
            chip.id,
            chip.label,
            chip.action || (chip.lit ?? false),
            x + width / 2,
            top + r * (CHIP_HEIGHT + 8) + CHIP_HEIGHT / 2,
            chipLabel(chip.label),
            chip.action ? actionColor : chipColor,
            chip.name,
            pad,
          );
          x += width + 8;
        }
      });
    };

    // A slider: a word at either end, the rail between them and the knob on it
    const slider = screen.slider;
    let rail                  ;
    const placeSlider = (x0        , top        , width        ) => {
      if (!slider) {
        return;
      }
      const y = top + SLIDER_HEIGHT / 2;
      let [from, to] = [x0 + 10, x0 + width - 10];
      const word = (text        ) =>
        this.text(text, { size: 11.5, color: "#b9b4d6" });
      if (slider.left) {
        const block = word(slider.left);
        specs.push(this.place("slider:left", block, x0 + block.width / 2, y));
        from = x0 + block.width + 16;
      }
      if (slider.right) {
        const block = word(slider.right);
        specs.push(
          this.place("slider:right", block, x0 + width - block.width / 2, y),
        );
        to = x0 + width - block.width - 16;
      }
      const length = Math.round((to - from) / 2) * 2;
      specs.push(
        this.place("slider:rail", this.rail(length), from + length / 2, y),
      );
      specs.push(
        this.place(
          "slider:knob",
          this.knob(accent),
          from + length * slider.value,
          y,
          { from: { scale: 0.3 } },
        ),
      );
      targets.push({
        kind: "slider",
        id: slider.id,
        label: slider.name,
        x: from + length / 2,
        y,
        w: length + 28,
        h: SLIDER_HEIGHT + 4,
        keys: ["slider:knob"],
      });
      rail = { x: from, y, w: length };
    };

    const heading = this.text(screen.heading, {
      size: screen.title ? Math.min(46, textWidth / 8) : 22,
      weight: 750,
      color: css(hsl(screen.hue, 0.95, 0.84)),
      align,
      maxWidth: textWidth,
    });
    const caption = this.text(screen.caption, {
      size: screen.title ? 17 : 15.5,
      lineHeight: screen.title ? 24 : 21.5,
      color: "#ebe8fb",
      accent,
      accentFont: MONO,
      maxWidth: textWidth,
      align,
    });
    const code = screen.code
      ? this.code(screen.code, screen.codeSize ?? 12.5, textWidth - 4)
      : undefined;
    const next = screen.next ? chipLabel(screen.next) : undefined;
    // In a tall window the hint sits between the two chips that lead back and on
    const between =
      W - 2 * (16 + 44 + 10) - (next ? widthOf(screen.next) - 44 : 0);
    // In a low window it sits under the stage, left of those chips
    const under =
      W -
      (left + column + 28) -
      16 -
      (next ? widthOf(screen.next) : 0) -
      52 -
      16;
    const hint = screen.hint
      ? this.text(screen.hint, {
          size: 11.5,
          lineHeight: 15,
          color: "#9a95b8",
          align,
          maxWidth: low ? under : wide || screen.title ? textWidth : between,
        })
      : undefined;
    const nextColor = hsl(screen.hue + 30, 0.9, 0.62);
    const back = screen.title ? undefined : chipLabel("‹");

    // Progress dots, the current one larger
    const dot = this.dot(3);
    const dotsWidth = (screen.count - 1) * 15;
    // A wide window's column sits a little above the middle
    const controls =
      chipsHeight + (slider ? SLIDER_HEIGHT + (chipsHeight > 0 ? 10 : 0) : 0);
    const columnHeight =
      22 +
      heading.height +
      8 +
      caption.height +
      20 +
      (code ? code.height + 20 : 0) +
      controls +
      (controls > 0 ? 26 : 0) +
      CHIP_HEIGHT +
      14 +
      (hint ? hint.height : 0);
    const top = low
      ? 14
      : wide
        ? Math.round(Math.max(20, Math.min(130, (H - columnHeight) * 0.4)))
        : 20;
    for (let i = 0; i < screen.count; i += 1) {
      const x = (wide ? left + 4 : (W - dotsWidth) / 2) + i * 15;
      specs.push(this.place(`dot:${i}`, dot, x, top));
      targets.push({
        kind: "dot",
        id: String(i),
        label: `Go to part ${i + 1} of ${screen.count}`,
        x,
        y: top,
        w: 15,
        h: 30,
        keys: [`dot:${i}`],
      });
    }
    const sound = this.text("♪", { size: 17, weight: 700 });
    specs.push(this.place("sound", sound, W - 24, 22));
    targets.push({
      kind: "sound",
      id: "sound",
      label: "Sound on or off",
      x: W - 24,
      y: 22,
      w: 36,
      h: 36,
      keys: ["sound"],
    });

    let stage      ;
    // How much smaller the unit must be for this screen to fit, 1 when it does
    let fits        ;
    if (wide) {
      // One column, top down
      let y = top + 22;
      specs.push(
        this.place(
          "heading",
          heading,
          mid(heading.width),
          y + heading.height / 2,
        ),
      );
      y += heading.height + 8;
      specs.push(
        this.place(
          "caption",
          caption,
          mid(caption.width),
          y + caption.height / 2,
        ),
      );
      y += caption.height + 20;
      if (code) {
        specs.push(
          this.place("code", code, mid(code.width), y + code.height / 2),
        );
        y += code.height + 20;
      }
      placeChips(y);
      y += chipsHeight;
      if (slider) {
        y += chipsHeight > 0 ? 10 : 0;
        placeSlider(left, y, Math.min(textWidth, 380));
        y += SLIDER_HEIGHT;
      }
      const x0 = left + column + (low ? 28 : 40);
      if (low) {
        // The way back and on sit under the stage at the right, with the hint left of them
        const navY = H - 28;
        const width = next ? widthOf(screen.next) : 0;
        if (next) {
          addChip(
            "next",
            "nav:next",
            screen.next,
            true,
            W - 16 - width / 2,
            navY,
            next,
            nextColor,
          );
        }
        if (back) {
          addChip(
            "prev",
            "nav:prev",
            "‹",
            false,
            W - 16 - width - 8 - 22,
            navY,
            back,
          );
        }
        if (hint) {
          specs.push(this.place("hint", hint, x0 + hint.width / 2, navY));
        }
        fits = Math.min(1, (H - 10) / y);
        stage = { x: x0, y: 12, w: W - x0 - 12, h: H - 12 - 54 };
      } else {
        y += controls > 0 ? 26 : 0;
        let x = left;
        if (back) {
          addChip(
            "prev",
            "nav:prev",
            "‹",
            false,
            x + 22,
            y + CHIP_HEIGHT / 2,
            back,
          );
          x += 52;
        }
        if (next) {
          const width = widthOf(screen.next);
          addChip(
            "next",
            "nav:next",
            screen.next,
            true,
            x + width / 2,
            y + CHIP_HEIGHT / 2,
            next,
            nextColor,
          );
        }
        y += CHIP_HEIGHT + 14;
        if (hint) {
          specs.push(
            this.place("hint", hint, mid(hint.width), y + hint.height / 2),
          );
          y += hint.height;
        }
        fits = Math.min(1, (H - 12) / y);
        stage = { x: x0, y: 20, w: W - x0 - 20, h: H - 40 };
      }
      const veil = this.veil(
        Math.ceil((x0 + 30) / 12) * 12,
        Math.ceil(H / 12) * 12,
        70,
        "right",
      );
      specs.unshift(
        this.place("veil:side", veil, veil.width / 2, veil.height / 2),
      );
    } else {
      // The name and the sentence at the top, the code, chips and the way on at the bottom, the stage between
      let y = screen.title ? Math.round(H * 0.13) : 38;
      specs.push(this.place("heading", heading, W / 2, y + heading.height / 2));
      y += heading.height + (screen.title ? 10 : 5);
      specs.push(this.place("caption", caption, W / 2, y + caption.height / 2));
      y += caption.height;

      const navY = H - 30;
      if (back) {
        addChip("prev", "nav:prev", "‹", false, 16 + 22, navY, back);
      }
      if (next) {
        const width = widthOf(screen.next);
        addChip(
          "next",
          "nav:next",
          screen.next,
          true,
          screen.title ? W / 2 : W - 16 - width / 2,
          screen.title ? H - 96 : navY,
          next,
          nextColor,
        );
      }
      if (hint) {
        specs.push(
          this.place(
            "hint",
            hint,
            screen.title
              ? W / 2
              : (16 + 44 + W - 16 - (next ? widthOf(screen.next) : 44)) / 2,
            screen.title ? H - 50 : navY,
          ),
        );
      }
      let bottom = (screen.title ? H - 96 : navY) - CHIP_HEIGHT / 2 - 12;
      if (chipsHeight > 0) {
        bottom -= chipsHeight;
        placeChips(bottom);
        bottom -= 10;
      }
      if (slider) {
        bottom -= SLIDER_HEIGHT;
        placeSlider(16, bottom, W - 32);
        bottom -= 4;
      }
      if (code) {
        bottom -= code.height;
        specs.push(this.place("code", code, W / 2, bottom + code.height / 2));
        bottom -= 8;
      }
      stage = { x: 8, y: y + 8, w: W - 16, h: Math.max(60, bottom - y - 8) };
      fits = Math.min(
        1,
        H / (H + (screen.leastStage ?? LEAST_STAGE) - (bottom - y - 8)),
      );
      const width = Math.ceil(W / 12) * 12;
      const above = this.veil(
        width,
        Math.ceil((stage.y + 34) / 12) * 12,
        44,
        "down",
      );
      const below = this.veil(
        width,
        Math.ceil((H - bottom + 34) / 12) * 12,
        44,
        "up",
      );
      specs.unshift(
        this.place("veil:top", above, W / 2, above.height / 2),
        this.place("veil:bottom", below, W / 2, H - below.height / 2),
      );
    }

    // A screen too tall for the window is laid out again in a smaller unit
    if (fits < 1 && this.shrinks < 4) {
      this.shrinks += 1;
      this.stage.shrink *= fits * 0.98;
      this.stage.resize();
      this.show(screen, style);
      return;
    }
    this.shrinks = 0;

    this.layout = { width: W, height: H, wide, stage, slider: rail };
    this.stage.rect = stage;
    this.added = [];
    const extras = screen.extras?.(this.layout, this) ?? [];
    const all = [...specs, ...extras, ...fills];

    // A screen of more splats than the pool holds would lose its last elements, so its text is rastered again more coarsely
    const total = all.reduce((sum, spec) => sum + spec.rows.count, 0);
    const room = this.stage.uiPool.capacity;
    if (total > room && this.thins < 4) {
      this.thins += 1;
      this.stage.thin *= Math.sqrt(room / total) * 0.97;
      this.show(screen, style);
      return;
    }
    this.thins = 0;
    targets.push(...this.added);
    this.targets = targets;
    this.stage.uiPool.morphTo(all, style);
    this.copy(screen, targets);
  }

  // The screen as headings, text and controls, off screen
          copy(screen        , targets          ) {
    const { heading, caption, code, prompt, controls } = this.copied;
    const texts                          = [
      [heading, screen.heading],
      [caption, screen.caption.replaceAll("`", "")],
      [code, screen.code ?? ""],
      [prompt, screen.prompt ?? ""],
    ];
    for (const [element, text] of texts) {
      if (element.textContent !== text) {
        element.textContent = text;
      }
    }

    // The controls are made again only when they are others, so a chip that only changed its state keeps the focus
    const shown = targets.filter((each) => each.kind !== "dot");
    const key = JSON.stringify(
      shown.map(({ kind, id, label }) => [kind, id, label]),
    );
    if (key !== this.controlsKey) {
      this.controlsKey = key;
      const focused = controls.contains(document.activeElement)
        ? (document.activeElement               ).dataset.id
        : undefined;
      this.range = undefined;
      controls.replaceChildren(
        ...shown.map((target) => {
          if (target.kind === "slider") {
            const range = Object.assign(document.createElement("input"), {
              type: "range",
              min: "0",
              max: "100",
            });
            range.setAttribute("aria-label", target.label);
            range.dataset.id = target.id;
            range.oninput = () =>
              this.onSlide?.(target, Number(range.value) / 100);
            this.range = range;
            return range;
          }
          const button = Object.assign(document.createElement("button"), {
            textContent: target.kind === "prev" ? "Back" : target.label,
          });
          button.dataset.id = target.id;
          button.onclick = () => this.onAction?.(target);
          // Keyboard focus shows on the canvas as a nudge of the chip
          button.onfocus = () => this.nudge(target.id);
          return button;
        }),
      );
      (
        controls.children[
          shown.findIndex((target) => target.id === focused)
        ]                           
      )?.focus();
    }

    // A chip that switches says whether it is on, and one that acts each time does not
    for (const button of controls.querySelectorAll("button")) {
      const chip = screen.chips.find((each) => each.id === button.dataset.id);
      if (chip && !chip.action) {
        button.setAttribute("aria-pressed", String(chip.lit ?? false));
      } else {
        button.removeAttribute("aria-pressed");
      }
    }
    if (this.range && screen.slider) {
      this.range.value = String(Math.round(screen.slider.value * 100));
    }
  }

  // What is under a point, with room for a thumb
  hit(x        , y        ) {
    return this.targets.find(
      (target) =>
        Math.abs(x - target.x) <= target.w / 2 + 5 &&
        Math.abs(y - target.y) <= target.h / 2 + 6,
    );
  }

  press(target        , x        , y        ) {
    for (const key of target.keys) {
      const el = this.stage.uiPool.element(key);
      if (el) {
        el.scale.target = 0.9;
      }
    }
    const chip = this.chips.get(target.id);
    if (chip) {
      chip.pressed.target = 1;
    }
    this.stage.uiPool.ripple(x, -y, 0, 0.6);
  }

  release(target        ) {
    // It springs back with a wobble
    const turn = (Math.random() - 0.5) * 5;
    for (const key of target.keys) {
      const el = this.stage.uiPool.element(key);
      if (el) {
        el.scale.target = 1;
        el.kick(2.2, turn);
      }
    }
    const chip = this.chips.get(target.id);
    if (chip) {
      chip.pressed.target = 0;
    }
  }

  // A nudge that draws the eye to a target
  nudge(id        ) {
    for (const key of [`chip:${id}:label`, `chip:${id}:fill`]) {
      this.stage.uiPool.element(key)?.kick(3.5);
    }
  }

  frame(dt        , time        , soundOn         ) {
    for (const chip of this.chips.values()) {
      chip.lit.step(dt);
      chip.pressed.step(dt);
      chip.look.lit = chip.lit.value;
      chip.look.pressed = chip.pressed.value;
    }
    const screen = this.screen;
    if (!screen) {
      return;
    }
    for (let i = 0; i < screen.count; i += 1) {
      const el = this.stage.uiPool.element(`dot:${i}`);
      if (el) {
        el.scale.target = i === screen.index ? 1.7 : 1;
        el.opacity.target =
          i === screen.index ? 1 : i < screen.index ? 0.6 : 0.28;
      }
    }
    // The way in beats, to be found
    if (
      screen.title &&
      Math.floor(time / 2.4) !== Math.floor((time - dt) / 2.4)
    ) {
      this.nudge("nav:next");
    }
    // The chips' glass takes the light
    for (const target of this.targets) {
      const fill = target.keys[1] && this.stage.uiPool.element(target.keys[1]);
      if (fill) {
        fill.look = 1;
      }
    }
    const sound = this.stage.uiPool.element("sound");
    if (sound) {
      sound.opacity.target = soundOn ? 0.9 : 0.28;
    }
  }
}


//# sourceURL=examples/projection-primer/ui.ts