// The dish rules: recipes, cook-method fit, the Judge's Twist and the kitchen-event pool.
// Mirrors the client's src/hub/content.js (CRATES / RECIPES / METHOD_FIT / dishBonus / TWISTS):
// change both together.

export const CAT_OF: Record<string, string> = {};
const CRATES: Record<string, string[]> = {
  protein: ["Salmon", "Lobster", "Wagyu", "Chicken", "Shrimp", "Octopus"],
  carbs: ["Bread", "Pasta", "Potato"],
  grains: ["Rice", "Oats", "Corn"],
  baking: ["Flour", "Egg", "Butter", "Chocolate"],
  veg: ["Mushroom", "Carrot", "Tomato", "Pepper", "Truffle"],
  fruit: ["Lemon", "Apple", "Berries", "Coconut", "Durian"],
  sauces: ["Honey", "Soy Sauce", "Chili"],
  garnish: ["Herbs", "Garlic", "Olives"],
};
for (const [cat, list] of Object.entries(CRATES)) for (const n of list) CAT_OF[n] = cat;
export const INGREDIENTS = new Set(Object.keys(CAT_OF));
export const METHODS = ["pan", "oven", "raw"] as const;
export type Method = (typeof METHODS)[number];

const METHOD_FIT: Record<string, Method[]> = {
  Mushroom: ["pan", "oven"], Lobster: ["pan", "oven"], Salmon: ["pan", "oven", "raw"], Wagyu: ["pan"], Rice: ["pan"],
  Carrot: ["pan", "oven", "raw"], Lemon: ["raw", "oven"], Honey: ["raw", "oven"], Shrimp: ["pan"], Octopus: ["pan"],
  Chocolate: ["oven", "raw"], Truffle: ["pan", "raw"], Coconut: ["raw", "oven"], Durian: ["raw"], Chicken: ["pan", "oven"],
};
const RAW_DANGER = new Set(["Chicken", "Wagyu", "Shrimp", "Octopus", "Lobster", "Rice"]);
export const FIT_BONUS = 0.08;
export const MISFIT = -0.06;
export const RAW_PENALTY = -0.15;

interface Recipe {
  id: string;
  needs: string[];
  method: Method;
  bonus: number;
}
export const RECIPES: Recipe[] = [
  { id: "citrus_salmon", needs: ["Salmon", "Lemon", "Herbs"], method: "pan", bonus: 0.08 },
  { id: "surf_turf", needs: ["Lobster", "Wagyu"], method: "pan", bonus: 0.08 },
  { id: "risotto", needs: ["Mushroom", "Rice", "Butter"], method: "pan", bonus: 0.07 },
  { id: "honey_chicken", needs: ["Chicken", "Honey", "Garlic"], method: "oven", bonus: 0.07 },
  { id: "garlic_lobster", needs: ["Lobster", "Butter", "Garlic"], method: "pan", bonus: 0.08 },
  { id: "teriyaki", needs: ["Rice", "Soy Sauce", "Honey"], method: "pan", bonus: 0.06 },
  { id: "steak_frites", needs: ["Wagyu", "Potato", "Herbs"], method: "pan", bonus: 0.08 },
  { id: "carrot_cake", needs: ["Carrot", "Flour", "Egg"], method: "oven", bonus: 0.07 },
  { id: "apple_pie", needs: ["Apple", "Flour", "Butter"], method: "oven", bonus: 0.07 },
  { id: "pancakes", needs: ["Berries", "Flour", "Egg"], method: "pan", bonus: 0.06 },
  { id: "salad", needs: ["Tomato", "Pepper", "Olives"], method: "raw", bonus: 0.05 },
  { id: "spicy_pasta", needs: ["Pasta", "Chili", "Garlic", "Tomato"], method: "pan", bonus: 0.09 },
  { id: "chowder", needs: ["Corn", "Potato", "Butter"], method: "pan", bonus: 0.06 },
  { id: "overnight_oats", needs: ["Oats", "Honey", "Lemon"], method: "raw", bonus: 0.05 },
  { id: "lava_cake", needs: ["Chocolate", "Flour", "Egg", "Butter"], method: "oven", bonus: 0.1 },
  { id: "coconut_shrimp", needs: ["Shrimp", "Coconut", "Chili"], method: "pan", bonus: 0.08 },
  { id: "octopus_tapas", needs: ["Octopus", "Olives", "Lemon"], method: "pan", bonus: 0.08 },
  { id: "truffle_pasta", needs: ["Truffle", "Pasta", "Butter"], method: "pan", bonus: 0.09 },
  { id: "bruschetta", needs: ["Bread", "Tomato", "Garlic", "Herbs"], method: "oven", bonus: 0.08 },
  { id: "durian_smoothie", needs: ["Durian", "Berries", "Honey"], method: "raw", bonus: 0.07 },
  { id: "shrimp_fried_rice", needs: ["Shrimp", "Rice", "Egg", "Soy Sauce"], method: "pan", bonus: 0.09 },
  { id: "berry_tart", needs: ["Berries", "Flour", "Butter"], method: "oven", bonus: 0.07 },
];

export const TWISTS = ["fruit", "veg", "garnish", "sauces", "grains", "baking"];
export const TWIST_BONUS = 0.05;
export const RUSH_BONUS = 0.04;
export const RUSH_WINDOW = 30; // seconds after a rush order is called
export const HOT_WINDOW = 30;
export const EVENT_POOL = ["power", "fire", "rush", "hotoven"] as const;
export type EventKind = (typeof EVENT_POOL)[number];

export interface DishBonus {
  recipe: string; // recipe id ("" = none)
  recipeBonus: number;
  fit: number;
  diversity: number;
  twistOk: boolean;
  twistBonus: number;
}

// Bounds a client `dish` message: up to 6 known, distinct ingredients and a known method.
export function cleanDish(raw: unknown): { items: string[]; method: Method } | null {
  const r = raw as { items?: unknown; method?: unknown } | null;
  if (!r || typeof r !== "object" || !Array.isArray(r.items)) return null;
  const items: string[] = [];
  for (const x of r.items) if (typeof x === "string" && INGREDIENTS.has(x) && !items.includes(x) && items.length < 6) items.push(x);
  const method = METHODS.includes(r.method as Method) ? (r.method as Method) : "raw";
  return { items, method };
}

export function dishBonus(items: string[], method: Method, mystery: string, twist: string): DishBonus {
  const have = new Set(items);
  let recipe: Recipe | null = null;
  for (const r of RECIPES) {
    if (!r.needs.every((n) => have.has(n))) continue;
    if (!recipe || r.needs.length > recipe.needs.length || (r.needs.length === recipe.needs.length && r.bonus > recipe.bonus)) recipe = r;
  }
  const recipeBonus = recipe ? (recipe.method === method ? recipe.bonus : recipe.bonus / 2) : 0;
  let fit = 0;
  if (method === "raw" && RAW_DANGER.has(mystery)) fit = RAW_PENALTY;
  else if (METHOD_FIT[mystery]) fit = METHOD_FIT[mystery].includes(method) ? FIT_BONUS : MISFIT;
  const cats = new Set(items.map((n) => CAT_OF[n]).filter(Boolean));
  const diversity = Math.min(0.05, cats.size * 0.012);
  const twistOk = !!twist && items.some((n) => CAT_OF[n] === twist);
  return { recipe: recipe?.id ?? "", recipeBonus, fit, diversity, twistOk, twistBonus: twistOk ? TWIST_BONUS : 0 };
}

// Two different events at random times: one early (35-60 s), one late (85-125 s).
export function pickEvents(rnd: () => number = Math.random): { kind: EventKind; at: number }[] {
  const pool = EVENT_POOL.slice().sort(() => rnd() - 0.5);
  return [
    { kind: pool[0], at: 35 + rnd() * 25 },
    { kind: pool[1], at: 85 + rnd() * 40 },
  ];
}
