/**
 * Worked dimensional budgets for a universal length measuring machine (ULM) set with grade 0
 * gauge blocks. They are full examples of how a budget is laid out: each line says where its
 * value comes from (Sourced, User, Assumption, Placeholder), what it means and what document
 * backs the treatment, and the CPU is stated as a straight line CPU = m·L + b that never
 * understates the root-sum-square.
 *
 * Values are typical starting numbers, not any one lab's: replace the Placeholder lines with
 * your own certificates, studies and checks before relying on the result.
 */

import type { BudgetContributor, UncertaintyBudget } from "../types/metrology";

// Shared starting inputs (what a lab would keep on one "inputs" sheet).
const ROOM_OFFSET_C = (3 * 5) / 9 / 2; // parts sit anywhere in 20 °C ± this (half a 3 °F room swing)
const ALPHA_STEEL = 11.5e-6; // /°C, typical gauge steel
const ALPHA_MISMATCH = 1e-6; // /°C, allowance for two steels not expanding alike
const SOAK_DIFF_C = 0.1; // °C left between gauge and master after soaking together
const ULM_MPE_FIXED_UIN = 0.1 / 0.0254; // 0.1 µm, the fixed part of the machine's MPE
const ULM_MPE_PPM = 0.5; // L/2000 µm with L in mm = 0.5 µm per m = 0.5 ppm
const ULM_REPEAT_UIN = 0.05 / 2 / 0.0254; // machine 2s repeatability 0.05 µm, as one s
const ULM_STEP_UIN = 1; // display step in use

const r3 = (v: number) => Number(v.toFixed(3));

const GUM_K = "Divide a stated expanded uncertainty by its k: GUM (JCGM 100:2008) 4.3.3.";
const GUM_RECT = "Limits with no better information, rectangular a/√3: GUM 4.3.7 eq. (7).";

/** Lines every ULM-with-gauge-blocks job shares: the master, the machine, the room. */
function commonLines(prefix: string): BudgetContributor[] {
  return [
    {
      id: `${prefix}-c1`,
      name: "Reference gauge block calibration",
      category: "Standard",
      input: "spec",
      value: "8.5µin + 1ppm",
      distribution: "normal",
      k: 2,
      basis: "Sourced",
      note: "The block's certificate uncertainty, (8.5 + 1·L) µin at k = 2; dividing by k gives one standard uncertainty.",
      reference: `Gauge block certificate from an accredited provider (typical grade 0 line, ASME B89.1.9 by ULM comparison). ${GUM_K} Replace with your own certificate.`,
    },
    {
      id: `${prefix}-c2`,
      name: "Gauge block drift between calibrations",
      category: "Standard",
      input: "spec",
      value: "2µin",
      distribution: "rectangular",
      basis: "Placeholder",
      note: "Blocks wear and change between calibrations.",
      reference: `${GUM_RECT} Replace with the change between your last two certificates.`,
    },
    {
      id: `${prefix}-c3`,
      name: "Length machine scale error (max permissible error)",
      category: "Standard",
      input: "spec",
      value: `${r3(ULM_MPE_FIXED_UIN)}µin + ${ULM_MPE_PPM}ppm`,
      distribution: "rectangular",
      basis: "Sourced",
      note: "The maker guarantees the scale within MPE = 0.1 µm + L/2000 µm (L in mm); any value inside the band is equally likely.",
      reference: `Manufacturer's specification for the length machine, at 20 ± 0.2 °C. ${GUM_RECT}`,
    },
    {
      id: `${prefix}-c4`,
      name: "Length machine resolution, zero and reading",
      category: "Standard",
      input: "spec",
      value: `${ULM_STEP_UIN / 2}µin`,
      distribution: "rectangular",
      sensitivity: r3(Math.SQRT2),
      basis: "User",
      note: "Each reading can be off by half a display step. Two readings (zero on the master, then the part) give the √2.",
      reference: `Display step in use, 1 µin. Half-width = half the step: ${GUM_RECT} Two independent readings: GUM 5.1.2.`,
    },
    {
      id: `${prefix}-c5`,
      name: "Repeatability (Type A)",
      category: "Method",
      input: "spec",
      value: `${r3(ULM_REPEAT_UIN)}µin`,
      distribution: "normal",
      k: 1,
      basis: "Placeholder",
      note: "Until a repeatability study is done: the machine's 2s spec of 0.05 µm, taken as one s. Switch this line to Readings and type the study in.",
      reference: "Type A, experimental standard deviation: GUM 4.2.2 eq. (4); averaging n readings: GUM 4.2.3 eq. (5).",
    },
    {
      id: `${prefix}-c6`,
      name: "Room temperature, steel on steel comparison",
      category: "Environment",
      input: "thermal",
      alpha: ALPHA_MISMATCH,
      deltaT: ROOM_OFFSET_C,
      distribution: "rectangular",
      basis: "Assumption",
      note: "Gauge and master are both steel and soak together, so they grow together with the room. Only the difference in their expansion coefficients (±1 ppm/°C) is left, over the room's offset from 20 °C.",
      reference: `Thermal effects on end gauges: GUM Annex H.1. ${GUM_RECT} Room swing from a data logger; replace with your own.`,
    },
    {
      id: `${prefix}-c7`,
      name: "Gauge to master temperature difference",
      category: "Environment",
      input: "thermal",
      alpha: ALPHA_STEEL,
      deltaT: SOAK_DIFF_C,
      distribution: "rectangular",
      basis: "Placeholder",
      note: "A part fresh from the shelf or a hand sits warmer or cooler than the bench. Soak time shrinks it.",
      reference: `Treated like GUM Annex H.1.3.6 (temperature difference between the gauges, ±0.05 °C there). ${GUM_RECT} Measure with two probes to replace it.`,
    },
  ];
}

const benchLines = (prefix: string, start: number, contact: { name: string; note: string; value: string; reference: string }): BudgetContributor[] => [
  {
    id: `${prefix}-c${start}`,
    name: contact.name,
    category: "Method",
    input: "spec",
    value: contact.value,
    distribution: "rectangular",
    basis: "Placeholder",
    note: contact.note,
    reference: contact.reference,
  },
  {
    id: `${prefix}-c${start + 1}`,
    name: "Anvil flatness and parallelism",
    category: "Method",
    input: "spec",
    value: "2µin",
    distribution: "rectangular",
    basis: "Sourced",
    note: "If the anvils aren't flat and parallel, the reading depends on where the part touches.",
    reference: `Manufacturer's manual for the anvils; confirm with an optical flat. ${GUM_RECT}`,
  },
  {
    id: `${prefix}-c${start + 2}`,
    name: "Alignment, finding the true size",
    category: "Method",
    input: "spec",
    value: "1µin",
    distribution: "rectangular",
    basis: "Placeholder",
    note: "Rocking the part to find its true size; how well it's found.",
    reference: GUM_RECT,
  },
];

const META_FIELDS = (id: string, name: string, at: string) => ({
  id,
  name,
  version: 1,
  createdAt: at,
  updatedAt: at,
  createdBy: "USR-1",
  updatedBy: "USR-1",
});

export function exampleBudgets(at: string): UncertaintyBudget[] {
  const pins: UncertaintyBudget = {
    ...META_FIELDS("UB-2", "Plain pins and plug gauges on the length machine, 0–11.8 in", at),
    standardAssetId: "CAL-1005",
    withStandardIds: ["CAL-1006"],
    functionName: "Diameter",
    rangeLow: 0,
    rangeHigh: 11.811,
    unit: "in",
    displayUnit: "µin",
    kMode: "fixed",
    fixedK: 2,
    method:
      "Plain pins and plain plug gauges measured over the diameter between two flat anvils. The machine is zeroed on a gauge block and the pin is read directly, so the scale error is taken over the full length (conservative). L = pin diameter. The pin's own roundness and taper are not in the budget; report them with the result.",
    documents: "ASME B89.1.5, Measurement of Plain External Diameters for Use as Master Discs or Cylindrical Plug Gages. GUM JCGM 100:2008. ASME B89.7.3.2, Guidelines for the Evaluation of Dimensional Measurement Uncertainty. TUR per ANSI/NCSL Z540.3.",
    contributors: [
      ...commonLines("UB-2"),
      ...benchLines("UB-2", 8, {
        name: "Contact and force, round pin on flat anvils",
        note: "A round pin squashes a little more than a flat block under the same force. With a flattening correction applied, only the residual of the correction is left here.",
        value: "2µin",
        reference: `${GUM_RECT} Low measuring force (about 1 N) keeps it small; line-contact flattening per Puttock & Thwaite (1969) if corrected.`,
      }),
    ],
    note: "Fixed k = 2. CPU is the lab's standards and process only; the item's own resolution and repeatability go into the MU on the certificate.",
    active: true,
  };

  // Thread plugs, three-wire pitch diameter: one MODULAR budget for every size, pitch and Go/No-go.
  // The run gives TPI and D from the thread designation and P and W from the sheet's tagged rows;
  // L is the pitch diameter being measured (the Go or No-go nominal).
  const thread: UncertaintyBudget = {
    ...META_FIELDS("UB-4", "Thread plug pitch diameter, three wires on the length machine (any size, pitch, Go or No-go)", at),
    standardAssetId: "CAL-1005",
    withStandardIds: ["CAL-1006", "CAL-1007"],
    functionName: "Pitch Diameter",
    rangeLow: 0,
    rangeHigh: 2,
    unit: "in",
    displayUnit: "µin",
    kMode: "fixed",
    fixedK: 2,
    inputs: [
      { name: "TPI", label: "Threads per inch", value: 20, note: "From the designation (1/4-20 → 20; M6x1 → 25.4)." },
      { name: "D", label: "Basic major diameter", unit: "in", value: 0.25, note: "From the designation (1/4-20 → 0.25)." },
      { name: "P", label: "Pitch", unit: "in", formula: "1/TPI", note: "A sheet row tagged P gives it directly." },
      { name: "E", label: "Basic pitch diameter", unit: "in", formula: "D - 0.649519*P", note: "Unified 60° thread: D − 0.649519P. Used for the lead angle." },
      { name: "W", label: "Wire size", unit: "in", formula: "0.57735*P", note: "Best size 0.57735P; a sheet row tagged W (the certified size) replaces it." },
      { name: "lam", label: "Lead (helix) angle", unit: "rad", formula: "atan(P/(pi*E))", note: "tan λ = P ÷ (π E), single start." },
      { name: "LC", label: "Lead angle correction", unit: "µin", formula: "W*tan(lam)^2*cos(rad(30))/tan(rad(30))/2*1000000", note: "w·tan²λ·cos30°·cot30° ÷ 2 (ASME B1.2 term); applied to E." },
    ],
    method:
      "60° Unified (and metric) thread plugs, Go and No-go. The machine is zeroed on a gauge block near the size over wires, then reads M over three wires. Pitch diameter E = M + 0.866025P − 3W, plus the lead angle correction. L = the pitch diameter measured. One budget covers every size and pitch: the wire and lead-angle lines are worked out from each run's own TPI, P and W.",
    documents: "ASME B1.2, Gages and Gaging for Unified Inch Screw Threads. ASME B89.1.17, Measurement of Thread Measuring Wires. GUM JCGM 100:2008. ASME B89.7.3.2.",
    contributors: [
      ...commonLines("UB-4"),
      {
        id: "UB-4-c8",
        name: "Thread wire calibration, × 3 in the formula",
        category: "Standard",
        input: "formula",
        value: "11 + 1.5*W",
        unit: "µin",
        distribution: "normal",
        k: 2,
        sensitivityFormula: "1 + 1/sin(rad(30))",
        basis: "Sourced",
        note: "The wire certificate's (11 + 1.5·W) µin at k = 2. E takes away 3W, so any error in the wire size counts three times.",
        reference: `Thread wire certificate (typical accredited line, ASME B89.1.17). Sensitivity 1 + 1/sin 30° = 3 from E = M + 0.866025P − 3W. ${GUM_K}`,
      },
      {
        id: "UB-4-c9",
        name: "Wire to wire size difference in the set",
        category: "Standard",
        input: "spec",
        value: "5µin",
        distribution: "rectangular",
        sensitivity: 1.5,
        basis: "Sourced",
        note: "Each wire can sit up to half the 10 µin match band from the set's mean; one side of M sees one wire and the other two.",
        reference: `Wires in a set matched within 0.000010 in (ASME B1.2 / B89.1.17 practice). ${GUM_RECT}`,
      },
      {
        id: "UB-4-c10",
        name: "Lead angle correction, what's left",
        category: "Method",
        input: "formula",
        value: "0.1*LC",
        unit: "µin",
        distribution: "rectangular",
        basis: "Placeholder",
        note: "The correction LC is applied; 10 % of it is carried for how well the simple term models it. It grows as the pitch coarsens.",
        reference: `Lead angle term per ASME B1.2; check against your copy. ${GUM_RECT}`,
      },
      {
        id: "UB-4-c11",
        name: "Measuring force and wire compression",
        category: "Method",
        input: "spec",
        value: "10µin",
        distribution: "rectangular",
        basis: "Placeholder",
        note: "The wires flatten against the flanks; ASME B1.2 sets the force by pitch.",
        reference: GUM_RECT,
      },
      {
        id: "UB-4-c12",
        name: "Plug pitch error through the 0.866P term",
        category: "Method",
        input: "spec",
        value: "10µin",
        distribution: "rectangular",
        sensitivityFormula: "1/(2*tan(rad(30)))",
        basis: "Placeholder",
        note: "The formula uses the nominal pitch; the plug's own pitch under the wires can differ.",
        reference: `Sensitivity cot 30° ÷ 2 = 0.866025 from the three-wire formula. ${GUM_RECT}`,
      },
      ...benchLines("UB-4", 13, {
        name: "Half-angle error with best-size wires",
        note: "Best-size wires touch at the pitch line, so a flank angle error almost cancels. Enter a value when other wire sizes are used.",
        value: "0µin",
        reference: GUM_RECT,
      }),
    ],
    note: "Modular: sent to the table live, so each run works the CPU out for its own thread. Fixed k = 2.",
    active: true,
  };

  // Outside micrometers measured on grade 0 gauge blocks (the blocks are the standard, alone).
  const mics: UncertaintyBudget = {
    ...META_FIELDS("UB-5", "Outside micrometers on gauge blocks, 0–11.8 in", at),
    standardAssetId: "CAL-1006",
    functionName: "Length",
    rangeLow: 0,
    rangeHigh: 11.811,
    unit: "in",
    displayUnit: "µin",
    kMode: "fixed",
    fixedK: 2,
    method:
      "The micrometer measures grade 0 gauge blocks (ASME B89.1.13 style); the blocks are the reference. L = block length. Anvil flatness and parallelism are checked with optical flats and parallels as their own result; the line here is how they affect the size reading.",
    documents: "ASME B89.1.13, Micrometers. GUM JCGM 100:2008. ASME B89.7.3.2.",
    contributors: [
      ...commonLines("UB-5").filter((c) => /calibration|drift|steel on steel/.test(c.name)),
      {
        id: "UB-5-c8",
        name: "Micrometer frame vs block temperature (hand heat)",
        category: "Environment",
        input: "thermal",
        alpha: ALPHA_STEEL,
        deltaT: 0.5,
        distribution: "rectangular",
        basis: "Placeholder",
        note: "Body heat in the frame. Gloves and a stand shrink it.",
        reference: `Treated like GUM Annex H.1.3.6. ${GUM_RECT}`,
      },
      {
        id: "UB-5-c9",
        name: "Measuring force and frame deflection",
        category: "Method",
        input: "spec",
        value: "10µin",
        distribution: "rectangular",
        basis: "Placeholder",
        note: "Ratchet or friction thimble variation.",
        reference: GUM_RECT,
      },
      {
        id: "UB-5-c10",
        name: "Micrometer anvil flatness and parallelism",
        category: "Method",
        input: "spec",
        value: "14µin",
        distribution: "rectangular",
        basis: "Placeholder",
        note: "From the optical flat and parallel check (assumes the maximum allowed).",
        reference: `ASME B89.1.13 flatness and parallelism limits. ${GUM_RECT}`,
      },
    ],
    note: "Fixed k = 2. The gauge blocks alone are the standard.",
    active: true,
  };

  // Calipers on gauge blocks (outside jaws).
  const calipers: UncertaintyBudget = {
    ...META_FIELDS("UB-6", "Calipers on gauge blocks, outside jaws, 0–12 in", at),
    standardAssetId: "CAL-1006",
    functionName: "Outside Jaws",
    rangeLow: 0,
    rangeHigh: 12,
    unit: "in",
    displayUnit: "µin",
    kMode: "fixed",
    fixedK: 2,
    method:
      "The caliper's outside jaws close on grade 0 gauge blocks at several points along the beam. L = block length. The caliper's Abbe offset (the scale is not in line with the jaws) makes jaw force the main process effect.",
    documents: "ASME B89.1.14, Calipers. GUM JCGM 100:2008. ASME B89.7.3.2.",
    contributors: [
      ...commonLines("UB-6").filter((c) => /calibration|drift|steel on steel/.test(c.name)),
      {
        id: "UB-6-c8",
        name: "Caliper vs block temperature (hand heat)",
        category: "Environment",
        input: "thermal",
        alpha: ALPHA_STEEL,
        deltaT: 0.5,
        distribution: "rectangular",
        basis: "Placeholder",
        note: "The beam warms in the hand.",
        reference: `Treated like GUM Annex H.1.3.6. ${GUM_RECT}`,
      },
      {
        id: "UB-6-c9",
        name: "Jaw force and Abbe error",
        category: "Method",
        input: "spec",
        value: "100µin",
        distribution: "rectangular",
        basis: "Placeholder",
        note: "Different closing force tilts the slider; the scale is offset from the jaws, so the tilt shows as size. Measure it with a repeat study at light and firm force.",
        reference: `Abbe principle; ASME B89.1.14. ${GUM_RECT}`,
      },
      {
        id: "UB-6-c10",
        name: "Jaw flatness and parallelism where the block touches",
        category: "Method",
        input: "spec",
        value: "100µin",
        distribution: "rectangular",
        basis: "Placeholder",
        note: "Worn jaw tips read differently from the heel.",
        reference: `ASME B89.1.14 jaw checks. ${GUM_RECT}`,
      },
    ],
    note: "Fixed k = 2. The gauge blocks alone are the standard.",
    active: true,
  };

  // Gauge blocks compared with a master block of the same size on the length machine.
  const blocks: UncertaintyBudget = {
    ...META_FIELDS("UB-7", "Gauge blocks by comparison with a master on the length machine, 0–11.8 in", at),
    standardAssetId: "CAL-1005",
    withStandardIds: ["CAL-1006"],
    functionName: "Length",
    rangeLow: 0,
    rangeHigh: 11.811,
    unit: "in",
    displayUnit: "µin",
    kMode: "fixed",
    fixedK: 2,
    method:
      "The block is compared with a grade 0 master of the same nominal size, so the machine only measures the small difference. Both are steel at the same temperature, so the room swing cancels except for any difference in expansion coefficient and temperature between them. L = block length. With masters at (8.5 + 1L) µin, this suits grade 1 and 2 blocks at best: check the 4:1 before offering it.",
    documents: "GUM JCGM 100:2008 Annex H.1, End-gauge calibration. ASME B89.1.9, Gage Blocks. ISO 3650. ASME B89.7.3.2.",
    contributors: commonLines("UB-7").map((c) =>
      c.name.startsWith("Length machine scale")
        ? { ...c, value: `${r3(ULM_MPE_FIXED_UIN)}µin`, note: "Comparison with a master of the same size: the machine only measures the difference, so only the fixed part of its MPE applies." }
        : c.name.startsWith("Reference gauge block")
          ? { ...c, name: "Master block calibration" }
          : c
    ).concat(
      benchLines("UB-7", 8, {
        name: "Contact and force difference",
        note: "Same material and force on both, so this is small.",
        value: "2µin",
        reference: GUM_RECT,
      })
    ),
    note: "Fixed k = 2.",
    active: true,
  };

  return [pins, thread, mics, calipers, blocks];
}
