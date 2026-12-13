// The reference sheet for plant-lab.html: for each topic, what happens, which
// parameters steer it, where the code is, and edits to try.
//
// Code locations are found by text, not line number, so they follow your edits: `find`
// is a string to look for in `file`, or a list of strings to look for one after another
// (e.g. a class, then a method inside it). If a location can't be found, the page says
// so instead of pointing at the wrong line.

export const TOPICS = [
  {
    id: 'pipeline',
    title: 'Overview',
    lede: `
      <p>A plant isn't stored as a shape. A <code>.pla</code> file holds about 350 <b>parameters</b> and a
      random <b>seed</b>, and the picture is made in two separate passes:</p>
      <ol>
        <li><b>Grow.</b> Starting from a seed on day 0, <code>Plant.nextDay()</code> runs once per day. Each day the
        plant works out how heavy it should be, gives the new weight (biomass) to parts that ask for it, and
        lets buds decide whether to make new parts. The plant is a tree of <b>phytomers</b>: an internode
        (stem piece), its leaf or leaves, and the buds (meristems) beside them.</li>
        <li><b>Draw.</b> A 3D <b>turtle</b> walks the tree from the base, turning and moving as each part tells it.
        Stems draw as thick lines, while leaves, petals and fruit draw as small triangle meshes (3D objects,
        <code>.tdo</code>). A software rasterizer turns those into hard-edged pixels.</li>
      </ol>
      <p>Change a growth parameter and the plant regrows from day 0, because each day depends on the one before.
      Change a drawing parameter or the view and only the drawing is redone.</p>
      <p>Random choices (curves, branching) come from one generator seeded by the plant, in a fixed order. That's
      why the same file always grows the same plant. It also means that if your edit adds or removes a
      <code>random</code> call, every later choice changes and the whole plant changes.</p>`,
    code: [
      { file: 'src/model/plant.js', find: 'export function parsePlantFile(', label: 'parsePlantFile', note: '.pla text → Plant objects with parameters' },
      { file: 'src/model/plant.js', find: '  setAge(newAge) {', label: 'Plant.setAge', note: 'reset to day 0, then nextDay() until the age' },
      { file: 'src/model/plant.js', find: '  nextDay() {', label: 'Plant.nextDay', note: 'one day: target weight → allocate → each part\'s day' },
      { file: 'src/model/plant.js', find: '  allocate(amount, undistributed', label: 'Plant.allocate', note: 'ask every part its demand, then share out' },
      { file: 'src/model/parts.js', find: '  traverseWholePlant(mode) {', label: 'Traverser.traverseWholePlant', note: 'walks the tree for every pass, drawing included' },
      { file: 'src/model/parts.js', find: ['export class Meristem', '  nextDay() {'], label: 'Meristem.nextDay', note: 'buds: grow a new phytomer, branch, or flower' },
      { file: 'src/model/plant.js', find: '  draw(turtle) {', label: 'Plant.draw', note: 'stand the turtle up, apply view rotation, walk in Draw mode' },
      { file: 'src/model/turtle.js', find: '  drawInMillimeters(mm, partID) {', label: 'Turtle.drawInMillimeters', note: 'move forward, emitting a line' },
      { file: 'src/model/surface.js', find: '  finish() {', label: 'RasterSurface.finish', note: 'sort what was drawn, back to front, then paint it' },
      { file: 'src/model/surface.js', find: '  fillTriangle(', label: 'Raster.fillTriangle', note: 'the pixels themselves' },
    ],
    tries: [
      { file: 'src/model/plant.js', find: '  nextDay() {', text: 'Add <code>console.log(this.age, this.totalBiomass_pctMPB.toFixed(1))</code> as the first line of <code>Plant.nextDay</code>, save, and open the browser console (in the worker\'s context) to watch each day go by.' },
      { file: 'src/model/parts.js', find: '  traverseWholePlant(mode) {', text: 'Break something on purpose: delete a closing <code>}</code> and save. The lab shows the syntax error with its line and keeps drawing with your last working code. Put the brace back.' },
    ],
  },

  {
    id: 'age',
    title: 'Age & time',
    lede: `
      <p>Age is in days. Moving the age slider doesn't scrub through a saved film: <code>setAge(n)</code> resets the
      plant and grows it again, one <code>nextDay()</code> at a time. The lab grows forward from where it is when
      it can, so dragging right is cheap and dragging left starts over.</p>
      <p>The life cycle has a few clocks. <b>Age at maturity</b> is when the S-curve reaches full weight.
      <b>Flowering starts</b> is when buds may turn reproductive. After that, each flower moves through
      bud → open → unripe fruit → ripe fruit on its own day counts. Past maturity the original plant stops,
      while the lab's <b>overgrowth</b> setting keeps it gaining weight for extra days.</p>`,
    featured: ['kGeneralAgeAtMaturity', 'kGeneralAgeAtWhichFloweringStarts', 'kGeneralStartingSeedForRandomNumberGenerator',
      'kInternodeMinDaysToCreateInternode', 'kLeafMaxDaysToGrow', 'kFlowerMinDaysBeforeOpeningFemale', 'kFlowerDaysBeforeDropFemale', 'kFruitDaysToRipen'],
    categories: ['Timing'],
    code: [
      { file: 'src/model/plant.js', find: '  setAge(newAge) {', label: 'Plant.setAge', note: 'regrow from 0 to the age' },
      { file: 'src/model/plant.js', find: '  reset() {', label: 'Plant.reset', note: 'day 0; the random seed is set here' },
      { file: 'src/model/plant.js', find: '  lastDay() {', label: 'Plant.lastDay', note: 'maturity plus overgrowth days' },
      { file: 'src/model/plant.js', find: 'if (!this.floweringHasStarted && this.age >= g.ageAtWhichFloweringStarts)', label: 'flowering switch', note: 'in Plant.nextDay' },
      { file: 'src/model/parts.js', find: ['export class FlowerFruit', '  nextDay() {'], label: 'FlowerFruit.nextDay', note: 'bud → open → unripe → ripe, and dropping' },
    ],
    tries: [
      { file: 'src/model/parts.js', find: ['export class FlowerFruit', 'case FLOWER_BUD:'], text: 'In <code>FlowerFruit.nextDay</code>, make the <code>FLOWER_BUD</code> case set <code>this.stage = UNRIPE_FRUIT;</code> straight away. Flowers skip opening and go to fruit, and you\'ll see fruit colours early.' },
      { file: 'src/model/plant.js', find: '  reset() {', text: 'In <code>Plant.reset</code>, add <code>+ 1</code> to the seed. The same parameters grow a different individual, which shows how much of a plant\'s shape is chance.' },
    ],
  },

  {
    id: 'growth',
    title: 'Growth',
    lede: `
      <p>Weight is measured in <b>% of mature plant biomass</b> (MPB): 100 means the weight of the plant when
      it's mature. Each day <code>Plant.nextDay</code> reads the <b>growth curve</b> (an S-shaped curve set
      by two points) to get today's target, and the difference from yesterday is the new biomass to hand out.</p>
      <p><code>allocate</code> runs two passes over the plant. First every part says how much it <i>wants</i>
      (its demand, from its own optimal biomass and growing days). Then each gets the same fraction of what
      it asked for. Weight that nobody wants waits in <code>unallocated…</code> for the next day, and with
      overgrowth set to "wake", that leftover wakes dormant buds.</p>
      <p>Parts turn weight into size. An internode's length is <code>biomass × expansion ÷ optimal biomass ×
      length parameter</code>. A leaf's <code>propFullSize</code> is <code>biomass ÷ optimal biomass</code>,
      capped at 1.</p>
      <p>Once flowering starts, part of the weight goes to reproductive parts (flowers, fruit) up to the
      <b>fraction in reproductive structures</b>.</p>`,
    featured: ['kGeneralGrowthSCurve', 'kGeneralFractionReproductiveAllocationAtMaturity', 'kInternodeOptimalFinalBiomass', 'kLeafOptimalBiomass',
      'kLeafSCurve', 'kInternodeMaxDaysToAccumulateBiomass', 'kInternodeMinFractionOfOptimalInitialBiomassToCreateInternode_frn', 'kFruitOptimumMass_pctMPB'],
    categories: ['Biomass'],
    code: [
      { file: 'src/model/plant.js', find: 'let newTotal = clamp(100 * scurve(', label: 'today\'s target weight', note: 'the S-curve, times the overgrowth multiplier past maturity' },
      { file: 'src/model/support.js', find: 'export function scurve(', label: 'scurve', note: 'x / (x + e^(c1 − c2·x))' },
      { file: 'src/model/support.js', find: 'export function calcSCurveCoeffs(', label: 'calcSCurveCoeffs', note: 'turns the two points into c1, c2' },
      { file: 'src/model/plant.js', find: '  allocate(amount, undistributed', label: 'Plant.allocate', note: 'demand pass, then grow pass' },
      { file: 'src/model/parts.js', find: ['export class Internode', 'case Mode.DemandVegetative'], label: 'Internode demand', note: 'how much a stem asks for' },
      { file: 'src/model/parts.js', find: ['export class Leaf', 'case Mode.DemandVegetative'], label: 'Leaf demand', note: 'a leaf asks along its own S-curve' },
      { file: 'src/model/parts.js', find: ['export class Leaf', 'case Mode.GrowVegetative'], label: 'Leaf grow', note: 'propFullSize = biomass ÷ optimal' },
      { file: 'src/model/parts.js', find: '  propFullLength() {', label: 'Internode.propFullLength', note: 'biomass × expansion → length fraction' },
    ],
    tries: [
      { file: 'src/model/plant.js', find: 'let newTotal = clamp(100 * scurve(', text: 'After the <code>newTotal</code> line, add <code>newTotal *= 1.5;</code>. Parts can only take what they ask for, so watch which parts get bigger and how the parts count changes.' },
      { file: 'src/model/parts.js', find: ['export class Leaf', 'case Mode.GrowVegetative'], text: 'In Leaf\'s grow case, change <code>Math.min(swell, …)</code> to <code>Math.min(swell * 3, …)</code> and raise <i>Leaf optimal biomass</i>. Leaves can now grow past full size.' },
    ],
  },

  {
    id: 'size',
    title: 'Size',
    lede: `
      <p>Sizes are in <b>millimetres at optimal biomass</b>: a stem drawn at <code>propFullLength() ×
      length_mm</code>, a leaf's 3D object scaled by <code>propFullSize × scale%</code>. The turtle multiplies
      millimetres by the drawing scale to get pixels.</p>
      <p>The lab normally fits the plant to the picture, so making <i>everything</i> bigger looks like nothing
      happened. Change one part's size and compare proportions, or turn on <b>Compare with last commit</b> to
      see it beside the original.</p>
      <p>Stem widths go through the line brush (round, odd pixel widths), so small width changes may not
      show until they cross a pixel.</p>
      <p>A flower's own stem isn't the plant stem: it's the inflorescence stalk (<i>Primary stalk length</i>)
      and then the pedicel just under the flower, both as wide as the inflorescence <i>Stem width</i>.
      A tulip's whole stem is these; its plant stem is 0 mm long.</p>`,
    featured: ['kInternodeLengthAtOptimalFinalBiomassAndExpansion_mm', 'kInternodeWidthAtOptimalFinalBiomassAndExpansion_mm', 'kLeafScaleAtOptimalBiomass',
      'kLeafPetioleLengthAtOptimalBiomass_mm', 'kLeafPetioleWidthAtOptimalBiomass_mm', 'kFlowerScaleAtFullSizeFemale', 'kFruitScaleAtFullSize',
      'kInflorescenceInternodeWidthFemale', 'kInflorescenceTerminalStalkLengthFemale', 'kInflorescencePeduncleLengthFemale',
      'kInflorescencePedicelLengthFemale', 'kInternodeLengthMultiplierDueToBolting'],
    categories: ['Lengths', 'Widths', '3D objects'],
    code: [
      { file: 'src/model/parts.js', find: ['export class Internode', '  drawInternode() {'], label: 'Internode.drawInternode', note: 'length and width from biomass × mm parameters' },
      { file: 'src/model/parts.js', find: ['export class Leaf', '  drawWithDirection(direction) {'], label: 'Leaf.drawWithDirection', note: 'petiole size, then the leaf at propFullSize × scale' },
      { file: 'src/model/parts.js', find: '  draw3DObject(tdo, scale, faceColor, backfaceColor) {', label: 'Part.draw3DObject', note: 'every leaf, petal, fruit… goes through here' },
      { file: 'src/model/parts.js', find: '  drawStemSegment(length, width', label: 'Part.drawStemSegment', note: 'every stem-like line goes through here' },
      { file: 'src/model/turtle.js', find: '  drawInMillimeters(mm, partID) {', label: 'Turtle.drawInMillimeters', note: 'mm × scale = pixels' },
      { file: 'src/model/tdo.js', find: '  draw(turtle, scale, partID) {', label: 'Tdo.draw', note: 'mesh points × scale, through the turtle' },
    ],
    tries: [
      { file: 'src/model/parts.js', find: ['export class Internode', '  drawInternode() {'], text: 'In <code>drawInternode</code>, multiply <code>width</code> by 4. Every main stem goes thick while petioles and flower stalks stay thin, which shows which code draws which line.' },
      { file: 'src/model/parts.js', find: '  draw3DObject(tdo, scale, faceColor, backfaceColor) {', text: 'In <code>draw3DObject</code>, pass <code>scale * 0.5</code> to <code>tdo.draw</code>. All leaves, petals and fruit halve, so you see the bare skeleton of stems.' },
    ],
  },

  {
    id: 'nodes',
    title: 'Nodes & branching',
    lede: `
      <p>The plant grows from <b>meristems</b> (buds). The <b>apical</b> bud at each tip collects biomass and, once
      it has enough (or has waited long enough with a minimum), makes a new <b>phytomer</b>: an internode, one
      leaf (alternate) or two (opposite), and new <b>axillary</b> buds beside them. That happens in
      <code>createPhytomer</code>.</p>
      <p>Each day a dormant axillary bud may <b>branch</b>. <code>contemplateBranching</code> rolls a percent
      against the <b>branching index</b>, reduced for buds closer to the tip than the <b>apical dominance</b>
      distance. Without <i>secondary branching</i>, only buds on the main stem may branch.</p>
      <p>When flowering starts, buds may become reproductive and make <b>inflorescences</b> (flower clusters)
      instead. The original caps a plant at 10,000 parts (<code>MAX_PARTS</code>).</p>`,
    featured: ['kMeristemBranchingIndex', 'kMeristemBranchingDistance', 'kMeristemSecondaryBranchingIsAllowed', 'kMeristemBranchingIsSympodial',
      'kMeristemAndLeafArrangement', 'kGeneralNumApicalInflors', 'kGeneralNumAxillaryInflors', 'kMeristemDeterminateProbability',
      'kLeafCompoundNumLeaflets', 'kInflorescenceNumFlowersOnMainBranchFemale', 'kFlowerNumPetalsFemale'],
    categories: ['Numbers of things', 'Arrangement'],
    sections: ['Meristems (buds)'],
    code: [
      { file: 'src/model/parts.js', find: ['export class Meristem', '  nextDay() {'], label: 'Meristem.nextDay', note: 'active: grow; dormant: maybe branch (or wake)' },
      { file: 'src/model/parts.js', find: '  contemplateBranching() {', label: 'Meristem.contemplateBranching', note: 'the branching dice roll' },
      { file: 'src/model/parts.js', find: '  accumulateOrCreatePhytomer() {', label: 'accumulateOrCreatePhytomer', note: 'when a bud has enough to make a node' },
      { file: 'src/model/parts.js', find: '  createPhytomer(fractionOfFullSize) {', label: 'Meristem.createPhytomer', note: 'links a new internode in, adds side buds' },
      { file: 'src/model/parts.js', find: '  willCreateInflorescence() {', label: 'willCreateInflorescence', note: 'flower or not' },
      { file: 'src/model/parts.js', find: 'const MAX_PARTS', label: 'MAX_PARTS', note: 'the 10,000-part cap' },
    ],
    tries: [
      { file: 'src/model/parts.js', find: '  contemplateBranching() {', text: 'Make <code>contemplateBranching</code> start with <code>return true;</code>. Every bud branches, and the parts count climbs toward the 10,000 cap. (Large plants are slow. The lab stops a worker that takes too long.)' },
      { file: 'src/model/parts.js', find: 'const MAX_PARTS', text: 'Set <code>MAX_PARTS</code> to <code>300</code>. Growth stops early and the leftover biomass piles up. Watch the parts line flatten on the chart.' },
    ],
  },

  {
    id: 'angles',
    title: 'Angles',
    lede: `
      <p>The turtle measures angles in <b>256 steps per turn</b> (64 is a right angle) and rounds each one to a
      whole step in <code>angleIndex</code>, using lookup tables for sine and cosine.</p>
      <p>A quirk worth knowing: most parameters labelled "degrees" go to the turtle unconverted, so they act
      as 256ths of a turn. A branching angle of 30 turns about 42°. Only the phyllotactic angle and the
      view rotation are converted (<code>× 256 / 360</code>). The port keeps this because the bundled plants
      were tuned against it.</p>
      <p>Stems curve because each internode gets a random angle (normal distribution around the curving
      index). <b>Random sway</b> adds jitter to every angle. <b>Phyllotaxis</b> rotates each new node around
      the stem (137.5° is the golden angle).</p>`,
    featured: ['kGeneralPhyllotacticRotationAngle', 'kMeristemBranchingAngle', 'kInternodeCurvingIndex', 'kInternodeFirstInternodeCurvingIndex',
      'kLeafPetioleAngle', 'kGeneralRandomSway', 'kInflorescenceBranchAngleFemale', 'kInflorescencePedicelAngleFemale',
      'kInflorescencePeduncleAngleFromVegetativeStemFemale', 'kFlowerFemaleObject3DPullbackAngle'],
    categories: ['Angles', 'Rotations'],
    code: [
      { file: 'src/model/turtle.js', find: 'function angleIndex(angle) {', label: 'angleIndex', note: 'round to one of 256 steps' },
      { file: 'src/model/turtle.js', find: '  rotateZ(angle) {', label: 'Matrix.rotateZ', note: 'one of the three rotations' },
      { file: 'src/model/parts.js', find: '  calculateInternodeAngle() {', label: 'calculateInternodeAngle', note: 'random curving per stem piece' },
      { file: 'src/model/parts.js', find: 'zAngle += plant.pMeristem.branchingAngle;', label: 'branching angle', note: 'in drawInternode, unconverted' },
      { file: 'src/model/parts.js', find: 'phyllotacticRotationAngle * 256) / 360', label: 'phyllotaxis', note: 'in the traverser, converted from degrees' },
      { file: 'src/model/parts.js', find: '  angleWithSway(angle) {', label: 'Part.angleWithSway', note: 'random sway' },
      { file: 'src/model/plant.js', find: '  draw(turtle) {', label: 'Plant.draw', note: 'rotateZ(64) stands it up; then the view rotation' },
    ],
    tries: [
      { file: 'src/model/turtle.js', find: 'function angleIndex(angle) {', text: 'In <code>angleIndex</code>, change <code>round(angle)</code> to <code>Math.round(angle / 16) * 16</code>. Every angle snaps to 16 directions, which gives a crystalline plant.' },
      { file: 'src/model/parts.js', find: '  calculateInternodeAngle() {', text: 'Make <code>calculateInternodeAngle</code> end with <code>this.internodeAngle = 0;</code>. Stems go dead straight. The random call before it still runs, so the rest of the plant keeps its shape.' },
    ],
  },

  {
    id: 'colors',
    title: 'Colours',
    lede: `
      <p>Each part's colour is a parameter. Colours are Windows <code>TColor</code> numbers,
      <code>0x00BBGGRR</code> (blue in the high byte), made with <code>rgb(r, g, b)</code>.</p>
      <p>3D objects have a <b>front</b> and a <b>back</b> colour. Which one a triangle uses depends on its
      winding on screen (clockwise or not), worked out in <code>RasterSurface.drawTriangle</code>, so a leaf
      that twists over changes shade. Outlines are the face colour made darker with <code>darkerColor</code>.
      Fruit uses the "alternate" colours while unripe and the main ones once ripe.</p>
      <p>In boxes and wire frames, each outline is drawn in the face colour itself.</p>`,
    featured: ['kInternodeFaceColor', 'kLeafFaceColor', 'kLeafBackfaceColor', 'kLeafPetioleColor', 'kFlowerFemaleFaceColor', 'kFlowerFemaleBackfaceColor',
      'kFlowerSepalFemaleFaceColor', 'kFruitUnripeFaceColor', 'kFruitRipeFaceColor', 'kInflorescenceFemaleStalkColor', 'kInflorescenceFemalePedicelColor', 'kSeedlingLeafFaceColor', 'kRootTopFaceColor'],
    categories: ['Colors'],
    code: [
      { file: 'src/model/support.js', find: 'export const rgb', label: 'rgb', note: 'packs r, g, b into a TColor' },
      { file: 'src/model/support.js', find: 'export function darkerColor(', label: 'darkerColor', note: 'outline colour' },
      { file: 'src/model/parts.js', find: '  draw3DObject(tdo, scale, faceColor, backfaceColor) {', label: 'Part.draw3DObject', note: 'sets front, back and line colours' },
      { file: 'src/model/parts.js', find: '  setColorsWithAmendment(drawingTdo) {', label: 'setColorsWithAmendment', note: 'posing can override colours' },
      { file: 'src/model/parts.js', find: ['export class FlowerFruit', '  draw() {'], label: 'FlowerFruit.draw', note: 'which colours for bud, flower, unripe, ripe' },
      { file: 'src/model/surface.js', find: '  drawTriangle(a, b, c, partID) {', label: 'RasterSurface.drawTriangle', note: 'backFacing from winding' },
      { file: 'src/model/surface.js', find: '  paint(item) {', label: 'RasterSurface.paint', note: 'front or back colour, darker edges' },
    ],
    tries: [
      { file: 'src/model/surface.js', find: '  paint(item) {', text: 'In <code>paint</code>, swap <code>item.backColor</code> and <code>item.foreColor</code>. Every leaf and petal shows its back, so the plant is drawn inside out.' },
      { file: 'src/model/parts.js', find: '  draw3DObject(tdo, scale, faceColor, backfaceColor) {', text: 'In <code>draw3DObject</code>, use <code>darkerColor(faceColor, 120)</code> for the line colour. Outlines go nearly black in wire frames and boxes. In solids, edges come from <code>lineContrastIndex</code> instead (see Drawing).' },
    ],
  },

  {
    id: 'draw',
    title: 'Drawing',
    lede: `
      <p>Every part ends up as <b>lines</b> (stems) or <b>triangles</b> (3D objects). The draw mode decides what
      happens next (<code>DRAW_MODES</code> in turtle.js):</p>
      <ul>
        <li><b>Solids:</b> primitives are recorded, sorted back to front with the original's quicksort (each
        3D object as one item), then painted: triangles filled flat, edges darker by
        <code>lineContrastIndex</code>.</li>
        <li><b>Wire frames:</b> each triangle's three edges, painted immediately in walk order.</li>
        <li><b>Boxes:</b> each 3D object replaced by its screen bounding rectangle, drawn as two outlined
        triangles (hence the diagonal).</li>
      </ul>
      <p><b>▶ Paint</b> (under the day slider) replays the drawing one shape at a time, with each new shape
      outlined in red. Switch its order to <i>Turtle walk order</i> to see what the sort fixes.</p>
      <p>The raster fills triangles in horizontal spans and draws lines with Bresenham's algorithm and a
      round brush, with no anti-aliasing. <b>Line divisions</b> splits each stem into short segments that
      share its curve.</p>`,
    featured: ['kGeneralLineDivisions', 'kLeafPetioleTaperIndex', 'kInflorescencePedicelTaperIndexFemale', 'kFlowerFemaleBudOption'],
    categories: [],
    code: [
      { file: 'src/model/turtle.js', find: 'export const DRAW_MODES', label: 'DRAW_MODES', note: 'what each mode switches on' },
      { file: 'src/model/tdo.js', find: 'if (turtle.options.draw3DObjectsAsRects) {', label: 'boxes', note: 'in Tdo.draw: a rectangle instead of the mesh' },
      { file: 'src/model/turtle.js', find: '  drawTrianglesFromBoundsRect(rect) {', label: 'drawTrianglesFromBoundsRect', note: 'the two box triangles' },
      { file: 'src/model/surface.js', find: '  finish() {', label: 'RasterSurface.finish', note: 'the painter\'s sort' },
      { file: 'src/model/surface.js', find: 'export function quicksort(', label: 'quicksort', note: 'the original\'s, unstable on purpose' },
      { file: 'src/model/surface.js', find: '  paint(item) {', label: 'RasterSurface.paint', note: 'fill or outline' },
      { file: 'src/model/surface.js', find: '  fillTriangle(', label: 'Raster.fillTriangle', note: 'scanline fill' },
      { file: 'src/model/surface.js', find: '  line(x0, y0, x1, y1, color, width = 1) {', label: 'Raster.line', note: 'Bresenham with a round brush' },
      { file: 'src/model/surface.js', find: '  disc(width) {', label: 'Raster.disc', note: 'the brush shape' },
      { file: 'src/model/surface.js', find: '  lineSmooth(x0, y0, x1, y1, color, width = 1) {', label: 'Raster.lineSmooth', note: 'antialiased lines, for the Smooth lines switch (not in the original)' },
    ],
    tries: [
      { file: 'src/model/surface.js', find: '  finish() {', text: 'In <code>RasterSurface.finish</code>, comment out the <code>quicksort(…)</code> line and draw in Solids. Parts paint in walk order, so leaves behind the stem cover it: that\'s why the sort exists. Press ▶ Paint to watch it happen.' },
      { file: 'src/model/turtle.js', find: 'export const DRAW_MODES', text: 'In <code>DRAW_MODES.solids</code>, set <code>lineContrastIndex: 0</code> for no outlines, or <code>10</code> for heavy ones.' },
      { file: 'src/model/surface.js', find: '  line(x0, y0, x1, y1, color, width = 1) {', text: 'Make <code>Raster.line</code> ignore <code>width</code> (always 1). Stems become hairlines and the plant looks like a botanical sketch.' },
    ],
  },
];

// Short names for enum values; the parameter table only gives the default's.
export const ENUMS = {
  kMeristemAndLeafArrangement: ['Alternate', 'Opposite'],
  kLeafCompoundPinnateOrPalmate: ['Pinnate', 'Palmate'],
  kLeafCompoundPinnateArrangement: ['Alternate', 'Opposite'],
  kFlowerMaleBudOption: ['No bud', 'Single 3D object', 'Opening flower'],
  kFlowerFemaleBudOption: ['No bud', 'Single 3D object', 'Opening flower'],
};
