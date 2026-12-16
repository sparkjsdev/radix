import {
  boundaryNode,
  canLink,
  GROUP_INPUT,
  GROUP_OUTPUT,
  GROUP_PREFIX,
  groupOf,
  groupsInside,
  instancePaths,
  linkSources,
  splitPort,
  validate,
  valueFits,
  withGroups,
  zeroValue,
             
                  
                  
                 
               
                  
                
             
} from "./fx/index.js";

                                                    
                    
 

                                                          

                         
                   
                          
                                                 
                                                                                          
                 
                    
                
 

const HISTORY = 200;
// The boundary nodes' port that adds a group port when wired
export const NEW_PORT = "+";

const sanitize = (text        ) =>
  text.replace(/[^A-Za-z0-9_-]/g, "").replace(/^[^A-Za-z_]+/, "") || "port";
// "Noise scale" -> "noiseScale"
const camel = (text        ) =>
  sanitize(
    text
      .trim()
      .split(/\s+/)
      .map((word, i) =>
        i === 0
          ? word.charAt(0).toLowerCase() + word.slice(1)
          : word.charAt(0).toUpperCase() + word.slice(1),
      )
      .join(""),
  );

export class GraphDoc {
  graph       ;
  path           = [];
           registry                ;
          undoStack           = [];
          redoStack           = [];
  // Edits with the same gesture key share one undo step (a slider drag)
          gesture         ;
          listeners = new Set                          ();
          cachedLookup             ;

  constructor(registry                , graph       ) {
    this.registry = registry;
    this.graph = structuredClone(graph);
  }

  on(listener                          ) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

          emit(change        ) {
    this.cachedLookup = undefined;
    this.listeners.forEach((listener) => listener(change));
  }

  load(graph       ) {
    this.graph = structuredClone(graph);
    this.graph.links ??= [];
    this.path = [];
    this.undoStack = [];
    this.redoStack = [];
    this.gesture = undefined;
    this.emit({ kind: "structure", reason: "load" });
  }

  // The group whose inside is shown (undefined: the top)
  get groupName()                     {
    let name                    ;
    let level             = this.graph;
    for (const id of this.path) {
      name = groupOf(level.nodes[id]?.type ?? "");
      const group = name !== undefined ? this.graph.groups?.[name] : undefined;
      if (!group) {
        return undefined;
      }
      level = group;
    }
    return name;
  }

  get group()                         {
    const name = this.groupName;
    return name !== undefined ? this.graph.groups?.[name] : undefined;
  }

  // The nodes and links being edited
  get level()             {
    return this.group ?? this.graph;
  }

  // Node types at this level (groups and, inside one, its boundary nodes)
  get lookup()             {
    this.cachedLookup ??= withGroups(
      this.registry,
      this.graph.groups,
      this.groupName,
    );
    return this.cachedLookup;
  }

  // Every group but this one and those that contain it
  placeableGroups()           {
    const here = this.groupName;
    const groups = this.graph.groups ?? {};
    return Object.keys(groups).filter(
      (name) =>
        here === undefined ||
        (name !== here && !groupsInside(groups, name).has(here)),
    );
  }

  paletteDefs()            {
    const groups = this.placeableGroups()
      .map((name) => this.lookup.get(`${GROUP_PREFIX}${name}`) )
      .filter(Boolean);
    return [...this.registry.list(), ...groups];
  }

  isGroupNode(id        ) {
    const name = groupOf(this.level.nodes[id]?.type ?? "");
    return name !== undefined && Boolean(this.graph.groups?.[name]);
  }

  enter(id        ) {
    if (!this.isGroupNode(id)) {
      return false;
    }
    this.path = [...this.path, id];
    this.gesture = undefined;
    this.emit({ kind: "structure", reason: "enter" });
    return true;
  }

  // Up to depth levels from the top (default: one level up)
  exit(depth = this.path.length - 1) {
    if (depth < 0 || depth >= this.path.length) {
      return false;
    }
    this.path = this.path.slice(0, depth);
    this.gesture = undefined;
    this.emit({ kind: "structure", reason: "exit" });
    return true;
  }

  // A param at this level as flat names, one per instance of the group
  flatParams(param        )           {
    const name = this.groupName;
    return name === undefined
      ? [param]
      : instancePaths(this.graph, name).map((prefix) => `${prefix}/${param}`);
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  errors() {
    return validate(this.graph, this.registry);
  }

  def(id        )                      {
    const node = this.level.nodes[id];
    return node && this.lookup.get(node.type);
  }

  // Linked inputs: "node.input" -> "node.output"
  sources() {
    return linkSources(this.level);
  }

  sourceOf(input        ) {
    return this.level.links.find((link) => link.to === input)?.from;
  }

  // Optional, unlinked and without a value: build sees nothing
  isAbsent(node        , input        ) {
    const def = this.def(node)?.inputs[input];
    return (
      def?.optional === true &&
      !this.sourceOf(`${node}.${input}`) &&
      this.level.nodes[node].inputs?.[input] === undefined
    );
  }

  // Undo snapshot, unless this edit continues the gesture key
          record(key         ) {
    if (key !== undefined && key === this.gesture) {
      return;
    }
    this.gesture = key;
    this.undoStack.push(JSON.stringify({ graph: this.graph, path: this.path }));
    if (this.undoStack.length > HISTORY) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  endGesture() {
    this.gesture = undefined;
  }

  undo() {
    return this.travel(this.undoStack, this.redoStack);
  }

  redo() {
    return this.travel(this.redoStack, this.undoStack);
  }

          travel(from          , to          ) {
    const snapshot = from.pop();
    if (!snapshot) {
      return false;
    }
    to.push(JSON.stringify({ graph: this.graph, path: this.path }));
    const state = JSON.parse(snapshot)                                    ;
    this.graph = state.graph;
    this.path = state.path;
    this.gesture = undefined;
    this.emit({ kind: "structure", reason: "history" });
    return true;
  }

  newId(type        , taken                          = this.level.nodes) {
    const base = sanitize(type.split(".").pop() ?? "node") || "node";
    if (!taken[base]) {
      return base;
    }
    for (let i = 2; ; i += 1) {
      if (!taken[`${base}${i}`]) {
        return `${base}${i}`;
      }
    }
  }

  addNode(type        , position                  ) {
    this.record();
    const id = this.newId(type);
    this.level.nodes[id] = {
      type,
      position: [Math.round(position[0]), Math.round(position[1])],
    };
    this.emit({ kind: "structure" });
    return id;
  }

  removeNodes(ids                  ) {
    const level = this.level;
    // A group keeps its boundary nodes
    const gone = new Set(
      [...ids].filter(
        (id) =>
          level.nodes[id] &&
          level.nodes[id].type !== GROUP_INPUT &&
          level.nodes[id].type !== GROUP_OUTPUT,
      ),
    );
    if (gone.size === 0) {
      return;
    }
    this.record();
    gone.forEach((id) => delete level.nodes[id]);
    level.links = level.links.filter(
      (link) =>
        !gone.has(splitPort(link.from)[0]) && !gone.has(splitPort(link.to)[0]),
    );
    if (level.params) {
      level.params = Object.fromEntries(
        Object.entries(level.params).filter(
          ([, port]) => !gone.has(splitPort(port)[0]),
        ),
      );
    }
    this.emit({ kind: "structure" });
  }

  // Why the output cannot feed the input, or undefined. A new port takes any type.
  canConnect(from        , to        )                     {
    const [fromNode, fromPort] = splitPort(from);
    const [toNode, toPort] = splitPort(to);
    const newIn =
      fromPort === NEW_PORT && this.level.nodes[fromNode]?.type === GROUP_INPUT;
    const newOut =
      toPort === NEW_PORT && this.level.nodes[toNode]?.type === GROUP_OUTPUT;
    const fromType = newIn ? undefined : this.def(fromNode)?.outputs[fromPort];
    const toType = newOut ? undefined : this.def(toNode)?.inputs[toPort]?.type;
    if ((!fromType && !newIn) || (!toType && !newOut) || (newIn && newOut)) {
      return "No such port";
    }
    if (fromNode === toNode) {
      return "A node cannot feed itself";
    }
    if (fromType && toType && !canLink(fromType, toType)) {
      return `${fromType} does not fit ${toType}`;
    }
    if (this.upstream(fromNode).has(toNode)) {
      return "That would make a loop";
    }
    return undefined;
  }

  // Nodes that id depends on, itself included
  upstream(id        ) {
    const seen = new Set        ();
    const visit = (node        ) => {
      if (seen.has(node)) {
        return;
      }
      seen.add(node);
      for (const link of this.level.links) {
        if (splitPort(link.to)[0] === node) {
          visit(splitPort(link.from)[0]);
        }
      }
    };
    visit(id);
    return seen;
  }

  // Replaces what fed the input, or returns why it can't. A wire to a new port
  // first adds that group port.
  link(from        , to        )                     {
    const error = this.canConnect(from, to);
    if (error) {
      return error;
    }
    if (this.sourceOf(to) === from) {
      return undefined;
    }
    this.record();
    const [fromNode, fromPort] = splitPort(from);
    const [toNode, toPort] = splitPort(to);
    const group = this.group;
    if (group && fromPort === NEW_PORT) {
      const def = this.def(toNode) .inputs[toPort];
      const value = this.level.nodes[toNode].inputs?.[toPort] ?? def.default;
      from = `${fromNode}.${this.addPort(group, "in", toPort, def.type, value, def)}`;
    }
    if (group && toPort === NEW_PORT) {
      const type = this.def(fromNode) .outputs[fromPort];
      to = `${toNode}.${this.addPort(group, "out", fromPort, type)}`;
    }
    const level = this.level;
    level.links = level.links.filter((link) => link.to !== to);
    level.links.push({ from, to });
    if (level.params) {
      level.params = Object.fromEntries(
        Object.entries(level.params).filter(([, port]) => port !== to),
      );
    }
    this.emit({ kind: "structure" });
    return undefined;
  }

  // Adds a group port without record or emit, and returns its name
          addPort(
    group            ,
    dir              ,
    name        ,
    type          ,
    value        ,
    like                                                ,
  ) {
    const ports = dir === "in" ? group.inputs : group.outputs;
    const port = this.newId(sanitize(name), ports);
    if (dir === "in") {
      group.inputs[port] = {
        type,
        default: structuredClone(value ?? zeroValue(type)),
        min: like?.min,
        max: like?.max,
        step: like?.step,
      };
    } else {
      group.outputs[port] = type;
    }
    return port;
  }

  // With every wire and value that used it, inside and on every instance
  removeGroupPort(dir              , port        ) {
    const name = this.groupName;
    const group = this.group;
    if (
      name === undefined ||
      !group ||
      !(dir === "in" ? group.inputs[port] : group.outputs[port])
    ) {
      return;
    }
    this.record();
    if (dir === "in") {
      delete group.inputs[port];
    } else {
      delete group.outputs[port];
    }
    const boundary = boundaryNode(
      group,
      dir === "in" ? GROUP_INPUT : GROUP_OUTPUT,
    ) ;
    const inside = `${boundary}.${port}`;
    group.links = group.links.filter(
      (link) => link.from !== inside && link.to !== inside,
    );
    if (dir === "out") {
      const node = group.nodes[boundary];
      if (node.inputs) {
        delete node.inputs[port];
      }
    }
    for (const level of [
      this.graph,
      ...Object.values(this.graph.groups ?? {}),
    ]) {
      for (const [id, node] of Object.entries(level.nodes)) {
        if (node.type !== `${GROUP_PREFIX}${name}`) {
          continue;
        }
        const outside = `${id}.${port}`;
        level.links = level.links.filter((link) =>
          dir === "in" ? link.to !== outside : link.from !== outside,
        );
        if (dir === "in" && node.inputs) {
          delete node.inputs[port];
        }
        if (level.params) {
          level.params = Object.fromEntries(
            Object.entries(level.params).filter(
              ([, target]) => target !== outside,
            ),
          );
        }
      }
    }
    this.emit({ kind: "structure" });
  }

  renameGroup(label        ) {
    const group = this.group;
    const text = label.trim();
    if (!group || !text || group.label === text) {
      return;
    }
    this.record();
    group.label = text;
    this.emit({ kind: "structure" });
  }

  unlink(to        ) {
    const from = this.sourceOf(to);
    if (from) {
      this.record();
      this.level.links = this.level.links.filter((link) => link.to !== to);
      this.emit({ kind: "structure" });
    }
    return from;
  }

  // A param write, except that giving an absent optional input a value changes the structure
  setValue(node        , input        , value       , gesture         ) {
    const target = this.level.nodes[node];
    if (!target) {
      return;
    }
    const absent = this.isAbsent(node, input);
    this.record(gesture);
    target.inputs = { ...target.inputs, [input]: structuredClone(value) };
    const param = `${node}.${input}`;
    this.emit(
      absent
        ? { kind: "structure" }
        : this.sourceOf(param)
          ? { kind: "layout" }
          : { kind: "value", param, params: this.flatParams(param), value },
    );
  }

  // Make an optional input absent again
  clearValue(node        , input        ) {
    const level = this.level;
    const target = level.nodes[node];
    if (
      target?.inputs?.[input] === undefined ||
      !this.def(node)?.inputs[input]?.optional
    ) {
      return;
    }
    this.record();
    const inputs = { ...target.inputs };
    delete inputs[input];
    target.inputs = inputs;
    if (level.params) {
      level.params = Object.fromEntries(
        Object.entries(level.params).filter(
          ([, port]) => port !== `${node}.${input}`,
        ),
      );
    }
    this.emit({ kind: "structure" });
  }

  setOption(node        , name        , value                 ) {
    const target = this.level.nodes[node];
    if (!target || target.options?.[name] === value) {
      return;
    }
    this.record();
    target.options = { ...target.options, [name]: value };
    this.emit({ kind: "structure" });
  }

  // One undo step
  moveNodes(positions                               ) {
    const nodes = this.level.nodes;
    const moved = [...positions].filter(([id, [x, y]]) => {
      const position = nodes[id]?.position;
      return (
        nodes[id] &&
        (!position ||
          Math.round(x) !== position[0] ||
          Math.round(y) !== position[1])
      );
    });
    if (moved.length === 0) {
      return;
    }
    this.record();
    for (const [id, [x, y]] of moved) {
      nodes[id].position = [Math.round(x), Math.round(y)];
    }
    this.emit({ kind: "layout" });
  }

  // Why these nodes cannot be grouped, or undefined: a wire that leaves them and
  // comes back through another node would make the group feed itself
  groupProblem(ids                  )                     {
    const chosen = new Set(ids);
    const downstream = new Set        ();
    const stack = [...chosen];
    while (stack.length > 0) {
      const id = stack.pop() ;
      for (const link of this.level.links) {
        const to = splitPort(link.to)[0];
        if (splitPort(link.from)[0] === id && !downstream.has(to)) {
          downstream.add(to);
          stack.push(to);
        }
      }
    }
    const upstream = new Set(
      [...chosen].flatMap((id) => [...this.upstream(id)]),
    );
    const between = [...downstream].find(
      (id) => !chosen.has(id) && upstream.has(id),
    );
    return between
      ? `a wire leaves the selection and comes back through ${between}: add it to the selection`
      : undefined;
  }

  // Wires crossing the selection become the group's ports, and knobs on the
  // folded nodes group inputs so they keep working. Returns the instance's id
  // if anything was grouped.
  groupNodes(ids                  , label = "Group")                     {
    const level = this.level;
    const chosen = new Set(
      [...ids].filter((id) => {
        const def = this.def(id);
        return (
          def &&
          !def.output &&
          level.nodes[id].type !== GROUP_INPUT &&
          level.nodes[id].type !== GROUP_OUTPUT
        );
      }),
    );
    if (chosen.size === 0 || this.groupProblem(chosen)) {
      return undefined;
    }
    this.record();
    this.graph.groups ??= {};
    const name = this.newId(sanitize(label.toLowerCase()), this.graph.groups);
    const inputId = this.newId(
      "inputs",
      Object.fromEntries([...chosen].map((id) => [id, true])),
    );
    const outputId = this.newId(
      "outputs",
      Object.fromEntries([...chosen, inputId].map((id) => [id, true])),
    );
    const group             = {
      label,
      inputs: {},
      outputs: {},
      nodes: {},
      links: [],
    };

    const boxes = [...chosen].map((id) => level.nodes[id].position ?? [0, 0]);
    const x0 = Math.min(...boxes.map(([x]) => x));
    const x1 = Math.max(...boxes.map(([x]) => x));
    const y0 = Math.min(...boxes.map(([, y]) => y));
    const y1 = Math.max(...boxes.map(([, y]) => y));
    for (const id of chosen) {
      const node            = structuredClone(level.nodes[id]);
      if (node.position) {
        node.position = [node.position[0] - x0 + 260, node.position[1] - y0];
      }
      group.nodes[id] = node;
    }
    group.nodes[inputId] = {
      type: GROUP_INPUT,
      position: [0, Math.round((y1 - y0) / 2)],
    };
    group.nodes[outputId] = {
      type: GROUP_OUTPUT,
      position: [x1 - x0 + 520, Math.round((y1 - y0) / 2)],
    };

    // The folded nodes leave, so the card may take one of their ids
    const instance = this.newId(
      name,
      Object.fromEntries(
        Object.keys(level.nodes)
          .filter((id) => !chosen.has(id))
          .map((id) => [id, true]),
      ),
    );
    const outer                      = [];
    const inputFor = new Map                ();
    const outputFor = new Map                ();
    for (const link of level.links) {
      const fromIn = chosen.has(splitPort(link.from)[0]);
      const toIn = chosen.has(splitPort(link.to)[0]);
      if (fromIn && toIn) {
        group.links.push(structuredClone(link));
      } else if (toIn) {
        let port = inputFor.get(link.from);
        if (!port) {
          const [fromNode, fromPort] = splitPort(link.from);
          const [toNode, toPort] = splitPort(link.to);
          const type = this.def(fromNode) .outputs[fromPort];
          const target = this.def(toNode) .inputs[toPort];
          port = this.addPort(
            group,
            "in",
            toPort,
            type,
            target.type === type ? target.default : undefined,
            target,
          );
          inputFor.set(link.from, port);
          outer.push({ from: link.from, to: `${instance}.${port}` });
        }
        group.links.push({ from: `${inputId}.${port}`, to: link.to });
      } else if (fromIn) {
        let port = outputFor.get(link.from);
        if (!port) {
          const [fromNode, fromPort] = splitPort(link.from);
          port = this.addPort(
            group,
            "out",
            fromPort,
            this.def(fromNode) .outputs[fromPort],
          );
          outputFor.set(link.from, port);
          group.links.push({ from: link.from, to: `${outputId}.${port}` });
        }
        outer.push({ from: `${instance}.${port}`, to: link.to });
      } else {
        outer.push(link);
      }
    }

    const instanceInputs                        = {};
    if (level.params) {
      for (const [labelName, target] of Object.entries(level.params)) {
        const [node, input] = splitPort(target);
        if (!chosen.has(node)) {
          continue;
        }
        const def = this.def(node) .inputs[input];
        const value = level.nodes[node].inputs?.[input] ?? def.default;
        const port = this.addPort(
          group,
          "in",
          camel(labelName),
          def.type,
          value,
          def,
        );
        group.links.push({ from: `${inputId}.${port}`, to: target });
        instanceInputs[port] = structuredClone(value);
        level.params[labelName] = `${instance}.${port}`;
      }
    }

    for (const id of chosen) {
      delete level.nodes[id];
    }
    level.nodes[instance] = {
      type: `${GROUP_PREFIX}${name}`,
      position: [Math.round((x0 + x1) / 2), Math.round((y0 + y1) / 2)],
      ...(Object.keys(instanceInputs).length ? { inputs: instanceInputs } : {}),
    };
    level.links = outer;
    this.graph.groups[name] = group;
    this.emit({ kind: "structure" });
    return instance;
  }

  // The group goes too when nothing else uses it. Returns the placed nodes' ids.
  ungroup(id        )           {
    const level = this.level;
    const name = groupOf(level.nodes[id]?.type ?? "");
    const group = name !== undefined ? this.graph.groups?.[name] : undefined;
    if (!group || name === undefined) {
      return [];
    }
    this.record();
    const instance = level.nodes[id];
    const inputId = boundaryNode(group, GROUP_INPUT);
    const outputId = boundaryNode(group, GROUP_OUTPUT);
    const lookup = withGroups(this.registry, this.graph.groups, name);
    const rename = new Map                ();
    const taken                          = { ...level.nodes };
    delete taken[id];
    const inner = Object.entries(group.nodes).filter(
      ([innerId]) => innerId !== inputId && innerId !== outputId,
    );
    const positions = inner.map(([, node]) => node.position ?? [0, 0]);
    const cx =
      positions.reduce((sum, [x]) => sum + x, 0) /
      Math.max(1, positions.length);
    const cy =
      positions.reduce((sum, [, y]) => sum + y, 0) /
      Math.max(1, positions.length);
    const [ix, iy] = instance.position ?? [0, 0];
    // The card goes first: its contents may take its id
    delete level.nodes[id];
    for (const [innerId, node] of inner) {
      const newId = taken[innerId] ? this.newId(innerId, taken) : innerId;
      taken[newId] = true;
      rename.set(innerId, newId);
      const copy = structuredClone(node);
      if (copy.position) {
        copy.position = [
          Math.round(ix + copy.position[0] - cx),
          Math.round(iy + copy.position[1] - cy),
        ];
      }
      level.nodes[newId] = copy;
    }
    const at = (port        ) => {
      const [node, name2] = splitPort(port);
      return `${rename.get(node) ?? node}.${name2}`;
    };
    const outerSource = new Map(
      level.links
        .filter((link) => splitPort(link.to)[0] === id)
        .map((link) => [splitPort(link.to)[1], link.from]),
    );
    const outerTargets = level.links.filter(
      (link) => splitPort(link.from)[0] === id,
    );
    const links = level.links.filter(
      (link) => splitPort(link.to)[0] !== id && splitPort(link.from)[0] !== id,
    );
    const relabel = new Map                ();
    for (const link of group.links) {
      const [fromNode, fromPort] = splitPort(link.from);
      const [toNode, toPort] = splitPort(link.to);
      // Where the value comes from outside: a wire, or the instance's value
      const source =
        fromNode === inputId ? outerSource.get(fromPort) : at(link.from);
      const targets =
        toNode === outputId
          ? outerTargets
              .filter((outerLink) => splitPort(outerLink.from)[1] === toPort)
              .map((outerLink) => outerLink.to)
          : [at(link.to)];
      for (const target of targets) {
        if (source) {
          links.push({ from: source, to: target });
        } else if (fromNode === inputId) {
          const [targetNode, targetInput] = splitPort(target);
          const type =
            lookup.get(level.nodes[targetNode]?.type ?? "")?.inputs[targetInput]
              ?.type ??
            this.lookup.get(level.nodes[targetNode]?.type ?? "")?.inputs[
              targetInput
            ]?.type;
          let value =
            instance.inputs?.[fromPort] ?? group.inputs[fromPort]?.default;
          if (
            type &&
            value !== undefined &&
            !valueFits(type, value) &&
            typeof value === "number"
          ) {
            value =
              zeroValue(type) === 0
                ? value
                : (zeroValue(type)            ).map(() => value          );
          }
          if (
            type &&
            value !== undefined &&
            valueFits(type, value) &&
            level.nodes[targetNode]
          ) {
            level.nodes[targetNode].inputs = {
              ...level.nodes[targetNode].inputs,
              [targetInput]: structuredClone(value),
            };
            if (!relabel.has(`${id}.${fromPort}`)) {
              relabel.set(`${id}.${fromPort}`, target);
            }
          }
        }
      }
    }
    level.links = links;
    if (level.params) {
      level.params = Object.fromEntries(
        Object.entries(level.params).flatMap(([labelName, target]) => {
          if (splitPort(target)[0] !== id) {
            return [[labelName, target]];
          }
          const next = relabel.get(target);
          return next ? [[labelName, next]] : [];
        }),
      );
    }
    if (
      instancePaths(this.graph, name).length === 0 &&
      !Object.values(this.graph.groups ?? {}).some((g) =>
        Object.values(g.nodes).some(
          (node) => node.type === `${GROUP_PREFIX}${name}`,
        ),
      )
    ) {
      delete this.graph.groups [name];
    }
    this.emit({ kind: "structure" });
    return [...rename.values()];
  }
}


//# sourceURL=examples/fxedit/GraphDoc.ts