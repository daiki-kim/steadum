/**
 * Seed foods (slug, B-002) that are the same food as a row of the MEXT
 * Standard Tables (食品番号), DESIGN-8 3.1. The seed updates each of them in
 * place from the table (same slug and id, so menus and entries keep working)
 * and does not import that 食品番号 a second time.
 *
 * Only general ingredients measured in g are twins: the tables give values
 * per 100 g, and the seed's products hold typical label values rather than
 * one table food. A twin's display names and portions stay the seed's.
 */
export const MEXT_TWINS: Readonly<Record<string, string>> = {
  "rice-cooked": "01088",
  "brown-rice-cooked": "01085",
  "white-bread": "01026",
  "udon-boiled": "01039",
  "soba-boiled": "01128",
  "spaghetti-boiled": "01064",
  oatmeal: "01004",
  "chicken-breast-skinless": "11220",
  "chicken-thigh-skin": "11221",
  "chicken-tender": "11227",
  "ground-chicken": "11230",
  "pork-loin": "11123",
  "pork-tenderloin": "11140",
  "beef-round": "11047",
  "ground-beef": "11089",
  salmon: "10134",
  mackerel: "10154",
  "tuna-lean": "10253",
  shrimp: "10329",
  egg: "12004",
  "plain-yogurt": "13025",
  "processed-cheese": "13040",
  "tofu-firm": "04032",
  "tofu-silken": "04033",
  natto: "04046",
  broccoli: "06263",
  cabbage: "06061",
  tomato: "06182",
  spinach: "06267",
  carrot: "06212",
  onion: "06153",
  "bean-sprouts": "06291",
  shimeji: "08016",
  potato: "02017",
  "sweet-potato": "02006",
  banana: "07107",
  apple: "07148",
  mandarin: "07027",
  avocado: "07006",
  almonds: "05001",
  "olive-oil": "14001",
  miso: "17045",
  "soy-sauce": "17007",
  sugar: "03003",
  mayonnaise: "17042",
};
