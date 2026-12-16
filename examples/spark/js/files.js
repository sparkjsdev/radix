// Splat files on the GPU for the ports, with their spherical harmonics
                                    
                                                   
import {
  GpuArrays,
  GpuShPalette,
  SplatCollection,
  SplatGenerator,
  Splats,
  loadSplatFile as readSplatFile,
                      
                 
                 
                
                   
                     
                   
} from "@sparkjsdev/radix";

                             
                  
                    
                                                                          
                                                                          
                      
                                              
                        
 

                              
                       
                                     
                                                         
                                                                        
                
 

export async function loadSplatFile(
  renderer                ,
  url        ,
  { layout, encoding, onProgress, sh }              = {},
)                      {
  const { splats, shPalette } = await readSplatFile(url, {
    layout,
    encoding,
    onProgress,
    sh,
  });
  return fileOf(renderer, splats, shPalette);
}

// A table on the GPU, its LoD tree's leaves as indices
export function fileOf(
  renderer                ,
  data           ,
  shPalette            ,
)             {
  const leaves = lodLeaves(data);
  return {
    data,
    arrays: GpuArrays.fromData(renderer, data),
    indices: leaves && SplatGenerator.indices(renderer, leaves),
    shPalette: shPalette && GpuShPalette.upload(renderer, shPalette),
  };
}

export function releaseFile({ arrays, indices, shPalette }            ) {
  [arrays, indices, shPalette].forEach((each) => each?.dispose());
}

function lodLeaves(data           ) {
  const tree = Splats.findLodTree(data);
  if (!tree) {
    return undefined;
  }
  const nodes = tree.channels.node.data;
  const leaves = new Uint32Array(data.count);
  let count = 0;
  for (let i = 0; i < data.count; i += 1) {
    if (nodes[i * 2] === 0) {
      leaves[count++] = i;
    }
  }
  return leaves.subarray(0, count);
}

// modifiers run in object space
export function fileObject(
  file            ,
  {
    matrixWorld,
    modifiers,
  }   
                                
                                
    = {},
)                 {
  const { arrays, indices, shPalette } = file;
  if (!indices && !modifiers) {
    return SplatCollection.arrays(arrays, { matrixWorld, shPalette });
  }
  const generator = SplatGenerator.forArrays(arrays, {
    remap: indices ? "indices" : undefined,
    modifiers,
    shPalette,
  });
  return {
    generator,
    data: { splats: arrays, indices, shPalette },
    count: indices ? indices.count : arrays.count,
    matrixWorld,
  };
}


//# sourceURL=examples/spark/js/files.ts