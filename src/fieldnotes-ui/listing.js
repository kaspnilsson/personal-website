export function publicUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

export function originalListingUrl(candidate) {
  return publicUrl(candidate?.underlyingUrl) || publicUrl(candidate?.auction?.underlyingUrl) || publicUrl(candidate?.url);
}

export function sourceName(candidate) {
  const url = originalListingUrl(candidate);
  const host = url ? new URL(url).hostname.replace(/^www\./, '') : '';
  return ({ 'jp.mercari.com':'Mercari Japan', 'japan.us.mercari.com':'Mercari Japan', 'mercari.com':'Mercari US', '2ndstreet.jp':'2nd Street', 'ec.2ndstreetusa.com':'2nd Street US', 'globalbunjang.com':'Bunjang', 'fruitsfamily.com':'Fruits Family', 'shop.kind.co.jp':'Kindal', 'ragtag.jp':'Ragtag', 'auctions.yahoo.co.jp':'Yahoo Auctions', 'fromjapan.co.jp':'FromJapan', 'buyee.jp':'Buyee', 'item.fril.jp':'Rakuma', 'us.vestiairecollective.com':'Vestiaire', 'item.rakuten.co.jp':'Rakuten', 'grailed.com':'Grailed', 'ebay.com':'eBay', 'depop.com':'Depop', 'poshmark.com':'Poshmark' })[host] || candidate?.source || host || 'Source';
}
