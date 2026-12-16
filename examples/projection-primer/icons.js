// Small pictures of what lesson 1's values are, each drawn in a box of 14 units
                                    

                                  

function stroke(g   , color        , path            , width = 1.3) {
  g.beginPath();
  path();
  g.strokeStyle = color;
  g.lineWidth = width;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.stroke();
}

function fill(g   , color        , path            ) {
  g.beginPath();
  path();
  g.fillStyle = color;
  g.fill();
}

const icon = (name        , draw              )       => ({ name, draw });

export const ICONS = {
  // A place: a point in a cross
  center: icon("center", (g, color) => {
    fill(g, color, () => g.arc(7, 7, 2.3, 0, Math.PI * 2));
    stroke(g, color, () => {
      for (const [x, y] of [
        [0, -1],
        [0, 1],
        [-1, 0],
        [1, 0],
      ]) {
        g.moveTo(7 + x * 4.3, 7 + y * 4.3);
        g.lineTo(7 + x * 6.3, 7 + y * 6.3);
      }
    });
  }),
  // Sizes: an ellipse with its long and short axes
  scales: icon("scales", (g, color) => {
    stroke(g, color, () => g.ellipse(7, 7, 6.2, 3.4, 0, 0, Math.PI * 2));
    stroke(
      g,
      color,
      () => {
        g.moveTo(0.8, 7);
        g.lineTo(13.2, 7);
        g.moveTo(7, 3.6);
        g.lineTo(7, 10.4);
      },
      0.9,
    );
  }),
  // A turn: most of a circle, ending in an arrowhead
  turn: icon("turn", (g, color) => {
    stroke(g, color, () => g.arc(7, 7, 4.8, -0.5, Math.PI * 1.35));
    stroke(g, color, () => {
      g.moveTo(8.4, 2.6);
      g.lineTo(11.2, 4.7);
      g.lineTo(12, 1.4);
    });
  }),
  // A color: its red, green and blue
  rgb: icon("rgb", (g) => {
    fill(g, "#ff6b6b", () => g.arc(7, 4.2, 2.9, 0, Math.PI * 2));
    fill(g, "#63e88a", () => g.arc(3.9, 9.6, 2.9, 0, Math.PI * 2));
    fill(g, "#6aa6ff", () => g.arc(10.1, 9.6, 2.9, 0, Math.PI * 2));
  }),
  // How solid: a disc, half of it filled
  opacity: icon("opacity", (g, color) => {
    fill(g, color, () => g.arc(7, 7, 5.4, Math.PI / 2, Math.PI * 1.5));
    stroke(g, color, () => g.arc(7, 7, 5.4, 0, Math.PI * 2));
  }),
  // A place on the screen: a point in a frame
  screen: icon("screen", (g, color) => {
    stroke(g, color, () => g.rect(1, 2.6, 12, 8.8));
    fill(g, color, () => g.arc(8.6, 6.2, 1.8, 0, Math.PI * 2));
  }),
  // An angle: two lines from a point, and the arc between them
  angle: icon("angle", (g, color) => {
    stroke(g, color, () => {
      g.moveTo(12.5, 11.2);
      g.lineTo(1.6, 11.2);
      g.lineTo(10.6, 2.6);
    });
    stroke(g, color, () => g.arc(1.6, 11.2, 5.6, -0.76, 0), 0.9);
  }),
  // A flat ellipse at a slant: what an eye sees of a splat
  ellipse: icon("ellipse", (g, color) => {
    fill(g, color, () =>
      g.ellipse(7, 7, 6, 3.1, -0.5, Math.PI / 2, Math.PI * 1.5),
    );
    stroke(g, color, () => g.ellipse(7, 7, 6, 3.1, -0.5, 0, Math.PI * 2));
  }),
  // One corner of a quad
  corner: icon("corner", (g, color) => {
    stroke(g, color, () => g.rect(1.6, 4.4, 9, 8), 0.9);
    fill(g, color, () => g.arc(10.6, 4.4, 2.5, 0, Math.PI * 2));
  }),
  // Two axes across a quad
  uv: icon("uv", (g, color) => {
    stroke(g, color, () => {
      g.moveTo(2.4, 1.6);
      g.lineTo(2.4, 11.6);
      g.lineTo(12.4, 11.6);
      g.moveTo(0.6, 3.6);
      g.lineTo(2.4, 1.4);
      g.lineTo(4.2, 3.6);
      g.moveTo(10.4, 9.8);
      g.lineTo(12.6, 11.6);
      g.lineTo(10.4, 13.4);
    });
  }),
  // Where a splat stops: a circle in its quad
  cutoff: icon("cutoff", (g, color) => {
    stroke(g, color, () => g.rect(1.2, 1.2, 11.6, 11.6), 0.9);
    g.setLineDash([2, 1.6]);
    stroke(g, color, () => g.arc(7, 7, 4.1, 0, Math.PI * 2));
    g.setLineDash([]);
  }),
};


//# sourceURL=examples/projection-primer/icons.ts