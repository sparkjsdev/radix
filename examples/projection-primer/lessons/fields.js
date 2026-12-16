// What the lessons on a definition's fields share: one field at a time, by its chip or the way on,
// each with a few sentences, the code that sets it and, for most, a value on a slider
                                         
import {
  Dial,
  FLIGHT,
  coarseRose,
  view,
               
              
} from "../lesson.js";
import { Spring } from "../spring.js";
                                         

                        
                  
               
                                                             
                  
                                                       
                  
                                                                                                                 
                
 

// A lesson over one subject (the coarse rose unless it names another) and one projection. apply sets
// that projection's uniforms from how much each field shows, 0 to 1, and each slider's value, 0 to 1.
export function fieldsLesson                     (spec   
                  
              
                 
                                                      
                              
                                                                        
 )         {
  const names = Object.keys(spec.fields)          ;
  const per =    (make                   ) =>
    Object.fromEntries(names.map((name) => [name, make(name)]))           
           
       
     ;
  const level = per(() => new Spring(0, 120, 20));
  // Each slider moves by itself until it is dragged
  const dial = per((name) => new Dial(spec.fields[name].period ?? 5));
  let shown = names[0];

  const zoomOf = (name      ) => spec.fields[name].zoom ?? 1;

  function show(name      , ctx         ) {
    // The reader's own zoom stays unless the field asks for another
    if (zoomOf(name) !== zoomOf(shown)) {
      ctx.stage.zoom.target = zoomOf(name);
    }
    shown = name;
    dial[shown].restart();
    ctx.stage.pool.ripple(0, 0, 0, 0.8);
    if (spec.fields[shown].slider) {
      ctx.aha();
    }
  }

  return {
    heading: spec.heading,
    hue: spec.hue,
    enter({ stage }, back) {
      shown = names[back ? names.length - 1 : 0];
      stage.splats.method = spec.method;
      const { key, rows } = spec.subject ?? { key: "rose", rows: coarseRose };
      stage.pool.morphTo([{ key, rows: rows(stage), breath: 0.002 }], FLIGHT);
      view(stage, { zoom: zoomOf(shown) });
    },
    // Its projection's uniforms go back to rest, since another lesson may draw with it
    leave() {
      names.forEach((name) => level[name].set(0));
      spec.apply(
        per(() => 0),
        per((name) => dial[name].value),
      );
    },
    screen() {
      const { caption, code, slider } = spec.fields[shown];
      return {
        caption,
        code,
        chips: names.map((id) => ({ id, label: id, lit: shown === id })),
        prompt: `Field ${names.indexOf(shown) + 1} of ${names.length}. Tap one, or press Next:`,
        slider: slider
          ? {
              id: shown,
              name: `The ${slider} of ${shown}`,
              value: dial[shown].value,
              left: slider,
            }
          : undefined,
        hint: slider
          ? "the slider moves on its own until you drag it"
          : "drag to rotate, scroll or pinch to zoom",
      };
    },
    chip: (id, ctx) => show(id        , ctx),
    step(by, ctx) {
      const to = names[names.indexOf(shown) + by];
      if (to) {
        show(to, ctx);
      }
      return to !== undefined;
    },
    slide(id, value) {
      dial[id        ].set(value);
    },
    frame(dt, { ui }) {
      for (const name of names) {
        level[name].target = shown === name ? 1 : 0;
        level[name].step(dt);
      }
      dial[shown].step(dt);
      ui.slide(dial[shown].value);
      spec.apply(
        per((name) => level[name].value),
        per((name) => dial[name].value),
      );
    },
  };
}


//# sourceURL=examples/projection-primer/lessons/fields.ts