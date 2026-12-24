import assert from "node:assert/strict";
import { agriOffer, catalog, campaigns } from "../src/lib/agri";
import { mustBusiness } from "../src/lib/businesses";

const b = mustBusiness("agri");
assert.equal(agriOffer(b,"飲食店","").audience,"飲食店");
assert.equal(agriOffer(b,"スーパー","食堂").audience,"スーパー");
assert.match(agriOffer(b,"ギフト","").hook,/卸/);
const other = mustBusiness("oa");
assert.equal(agriOffer(other,"飲食店",""),other);
const link = '<a href="?pid=123" class="product-list__name">【先行予約】巨峰 30個限定 発送は8月</a>';
const products = catalog(link + link + '<a href="?pid=1">カート</a>');
assert.deepEqual(products,[{id:"123",name:"巨峰"}]);
const drafts = campaigns(products[0]);
assert.equal(drafts.length,6);
for (const d of drafts.slice(3)) assert.match(d.text,/https:\/\/mb-musubi\.net\/\?pid=123&utm_source=/);
console.log("Agri OK");
