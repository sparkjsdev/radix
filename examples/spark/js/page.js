// The page around a Spark port; test/e2e/examples.spec.ts reads window.example
                                    
                                                   
import { createRenderer, getGpuCaps } from "@sparkjsdev/radix";

                
                    
                                                           
   
 

window.example = { ready: false, error: undefined };

const statusLine = document.createElement("div");
statusLine.id = "example-status";
document.body.append(statusLine);

function status(text        ) {
  statusLine.textContent = text;
  statusLine.classList.toggle("empty", !text);
}

function fail(error         ) {
  const err = error                     ;
  window.example.error = err?.stack ?? err?.message ?? String(error);
  status(`Error: ${err?.message ?? String(error)}`);
  statusLine.classList.add("error");
  console.error(error);
}

addEventListener("error", (event) => fail(event.error ?? event.message));
addEventListener("unhandledrejection", (event) => fail(event.reason));

// name is the Spark example's folder; note says what the port leaves out
export function examplePage(name        , { note }                    = {}) {
  return {
    status,
    fail,

    legend(html        ) {
      const element = document.createElement("div");
      element.className = "example-legend";
      element.innerHTML = html;
      document.body.append(element);
      return element;
    },

    progress(label        ) {
      return (fraction        , stage        ) =>
        status(`${label}: ${stage} ${Math.round(fraction * 100)}%`);
    },

    ready(renderer                ) {
      status("");
      if (document.getElementById("example-footer")) {
        return;
      }
      footer(name, getGpuCaps(renderer).backend === "webgpu", note);
      let frames = 5;
      const tick = () =>
        --frames > 0
          ? requestAnimationFrame(tick)
          : (window.example.ready = true);
      requestAnimationFrame(tick);
    },
  };
}

function footer(name        , webgpu         , note         ) {
  const params = new URLSearchParams(location.search);
  params.set("gpu", webgpu ? "webgpu-gl" : "webgpu");

  const element = document.createElement("div");
  element.id = "example-footer";
  element.innerHTML = [
    `<b>${webgpu ? "WebGPU" : "WebGL2"}</b>`,
    `<a href="?${params}">${webgpu ? "WebGL2" : "WebGPU"}</a>`,
    `<a href="https://sparkjs.dev/examples/#${name}" target="_blank">Spark original</a>`,
    '<a href="../index.html">all ports</a>',
    note ? `<span>${note}</span>` : "",
  ].join(" ");
  document.body.append(element);
}

                                                                         

// ?gpu=webgpu or webgpu-gl picks the backend, default auto. Pass pixelRatio
// only where the Spark example sets one.
export async function windowRenderer(
  camera                         ,
  { pixelRatio, ...options }                                            = {},
) {
  const gpu = new URLSearchParams(location.search).get("gpu");
  const renderer = (await createRenderer({
    backend: gpu === "webgpu" || gpu === "webgpu-gl" ? gpu : "auto",
    ...options,
  }))                  ;
  if (pixelRatio !== undefined) {
    renderer.setPixelRatio(pixelRatio);
  }
  renderer.setSize(innerWidth, innerHeight);
  document.body.append(renderer.domElement);

  addEventListener("resize", () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });
  return renderer;
}


//# sourceURL=examples/spark/js/page.ts