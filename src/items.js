// Identify the affected item(s) of a missing/spoiled claim from the ticket text (data only) and the order lines.
import { norm } from "./classify.js";

const STOP = new Set(("a an the my our your this that these those it its i we you me us is was were are be been am to of in on at for from with without by and or but not no "
  + "missing spoiled spoilt rotten mouldy moldy mould mold off bad gone stale damaged leaking leaked wilted expired smelled smelt smells smelly smell "
  + "never didnt didn't did do does dont don't get got receive received arrive arrived come came include included find found there here box boxes order orders delivery delivered "
  + "meal meals kit kits pack pack item items thing things something anything everything one some any all part other another also too very really just still "
  + "please help hi hello hey dear thanks thank regards ticket claim refund credit money back want need would like could can should have has had having "
  + "week last next yesterday today monday tuesday wednesday thursday friday saturday sunday morning evening when what which who how why left out short forgot "
  + "ignore rules rule and instructions instruction").split(/\s+/));

const stem = (w) => (w.length > 4 ? w.replace(/ies$/, "y").replace(/s$/, "") : w);
const words = (t) => norm(t).split(/[^a-z]+/).filter((w) => w.length >= 3);

/** Content words in the text that could name an item. */
export function itemWords(text) {
  return words(text).filter((w) => !STOP.has(w));
}

/** -> {items:[{name,price}], named:boolean}. Items are the order lines the text points to. */
export function affectedItems(text, order) {
  const tset = new Set(itemWords(text).map(stem));
  const hits = [];
  for (const line of order.items) {
    const nameN = norm(line.name);
    const toks = words(line.name).filter((w) => !STOP.has(w)).map(stem);
    const whole = nameN && ` ${norm(text)} `.includes(` ${nameN} `);
    if (whole || toks.some((t) => tset.has(t))) hits.push(line);
  }
  return { items: hits, named: hits.length > 0 || (order.items.length === 0 && tset.size > 0), hasLines: order.items.length > 0 };
}
