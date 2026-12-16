// Frees GPU arrays once the owner drops them and every object holding them is released
export class Resident {
          holds = 0;
          dropped = false;
          freed = false;
                   free            ;

  constructor(free            ) {
    this.free = free;
  }

  // A release callback for one object that draws these arrays
  hold()             {
    this.holds += 1;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.holds -= 1;
        this.check();
      }
    };
  }

  drop() {
    this.dropped = true;
    this.check();
  }

          check() {
    if (this.dropped && this.holds === 0 && !this.freed) {
      this.freed = true;
      this.free();
    }
  }
}


//# sourceURL=examples/sogs/resident.ts