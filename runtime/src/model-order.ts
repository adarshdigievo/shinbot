type Named = {id:string;name:string};

// The first version in a model's name: 6.3 in gpt-6.3-astra, 5.6 in claude-opus-5-6. Sizes (120b) and dates do not count.
function version(id:string) {
  const found = /(?<![\d.])(\d{1,2})(?![\db])(?:[.-](\d{1,2})(?![\da-z]))?/.exec(id);
  return found ? Number(found[1])*100+Number(found[2] || 0) : 0;
}
const split = (id:string) => {const at=id.lastIndexOf('/');return [id.slice(0,Math.max(at,0)),id.slice(at+1)];};
const names = new Intl.Collator('en',{numeric:true});

/** Catalogs carry no dates and list old models first. Gateways serve many vendors, which stay together. */
export function newestFirst(a:Named, b:Named) {
  const [vendorA,modelA]=split(a.id),[vendorB,modelB]=split(b.id);
  return names.compare(vendorA,vendorB) || version(modelB)-version(modelA) || names.compare(a.name,b.name);
}
