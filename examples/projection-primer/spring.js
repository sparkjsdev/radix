// A damped spring toward a target, stepped at a fixed rate so it stays stable on slow frames
export class Spring {
  value        ;
  target        ;
  velocity = 0;
  stiffness        ;
  damping        ;

  constructor(value = 0, stiffness = 260, damping = 21) {
    this.value = value;
    this.target = value;
    this.stiffness = stiffness;
    this.damping = damping;
  }

  set(value        ) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
  }

  step(dt        ) {
    for (let left = Math.min(dt, 0.1); left > 0; left -= 1 / 240) {
      const h = Math.min(left, 1 / 240);
      this.velocity +=
        (this.stiffness * (this.target - this.value) -
          this.damping * this.velocity) *
        h;
      this.value += this.velocity * h;
    }
  }
}

// Whether the page's motion should be slight: the system's setting, or ?motion=reduced | full
export const reducedMotion = (() => {
  const asked = new URLSearchParams(location.search).get("motion");
  return asked
    ? asked === "reduced"
    : matchMedia("(prefers-reduced-motion: reduce)").matches;
})();


//# sourceURL=examples/projection-primer/spring.ts