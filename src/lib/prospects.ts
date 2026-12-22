import { listLeads, listOutbox, runTick } from "./crm";
import { normalizeCompany } from "./auto/web";

export const goal = 100;

export function prospects(businessId: string) {
  const seen = new Set<string>();
  const mail = new Set<string>();
  const first = new Map(listOutbox({ businessId }).filter(o => o.stepKey === "A1").map(o => [o.leadId, o]));
  return listLeads({ businessId, stage: "A", status: "new" }).filter(l => {
    const key = normalizeCompany(l.company) || l.id;
    if (seen.has(key) || l.unsubscribed || l.meta.firstOrderAt || l.meta.verified === "invalid") return false;
    seen.add(key);
    return true;
  }).slice(0, goal).sort((a,b) => Number(!!b.email) - Number(!!a.email)).map(lead => {
    const item = first.get(lead.id);
    const address = lead.email.trim().toLowerCase();
    const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address);
    const duplicate = valid && mail.has(address);
    if (valid) mail.add(address);
    return { lead, item, valid, duplicate };
  });
}

export function prepareFirstEmails(businessId: string, selected: string[]) {
  const allowed = new Set(selected);
  const ids = prospects(businessId)
    .filter(r => allowed.has(r.lead.id) && !r.item && r.valid && !r.duplicate)
    .map(r => r.lead.id);
  return runTick(new Date(), { firstEmails: new Set(ids) }).created;
}
