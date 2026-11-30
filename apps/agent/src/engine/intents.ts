// What the customer's message asks for, and what the reply claims, when the code must not leave it to
// the model (architecture.md section 8.4). Small models (ollama:qwen2.5:7b) were seen accepting the
// customer's price, announcing orders they never created, and quoting totals without quote_cart.

const HUMAN_REQUEST = [
  /(?:\bparler|\bdiscuter|(?:^|\s)[ée]changer)\s+(?:avec\s+|ak\s+|à\s+|a\s+|au\s+|aux\s+)(?:le\s+|la\s+|un\s+|une\s+|votre\s+)?(?:vendeu[rs]e?|propri[ée]taire|g[ée]rant|patron|humain|personne|quelqu'un)/i,
  /\bpasse[zr]?[- ]moi\s+(?!le\s+prix)\w+/i,
  /\b(?:un|une)\s+(?:humain|vraie?\s+personne)\b/i,
  /\b(?:talk|speak)\s+to\s+(?:the\s+)?(?:owner|seller|vendor|a\s+human|someone|a\s+person)/i,
  /\b(?:i\s+(?:want|need|would\s+like)\s+(?:to\s+)?(?:talk|speak)\s+to\s+)?(?:a\s+)?(?:real|live)\s+(?:human|person)\b/i,
  // Spanish and Portuguese.
  /\bhabl(?:ar|o)\s+con\s+(?:el\s+|la\s+|un\s+|una\s+)?(?:vendedor[a]?|due[ñn]o|due[ñn]a|humano|persona|alguien|encargado)/i,
  /\bfal(?:ar|o)\s+com\s+(?:o\s+|a\s+|um\s+|uma\s+)?(?:vendedor[a]?|dono|dona|humano|pessoa|algu[ée]m|atendente)/i,
];

/** « Je veux parler au vendeur », « Passez-moi Awa », « talk to the owner », « hablar con el vendedor ». */
export function asksForHuman(text: string): boolean {
  return HUMAN_REQUEST.some((re) => re.test(text));
}

const NEGOTIATION = [
  /\bdernier\s+prix\b/i,
  /\b(?:remise|r[ée]duction|rabais|promo|ristourne)\b/i,
  /\b(?:baisser|diminuer)\b/i,
  /\bmoins\s+cher\b/i,
  // « faites-moi la robe à 10 000 », « fais-moi ça à 12 000 », « laissez-la à 8000 »
  // (\b only knows ASCII letters in JavaScript: no \b before « à ».)
  /\b(?:fai(?:s|tes)|laisse[sz]?)[- ](?:moi|nous|la|le|les)\b[^.?!\d]{0,40}?(?:\s[àa]|\spour)\s*\d/i,
  /\b(?:last|best)\s+price\b|\bdiscount\b/i,
  /\b(?:cheaper|lower\s+(?:the\s+)?price|better\s+price|price\s+down)\b/i,
  // « can you do it for 100 », « would you take 80 »
  /\b(?:can|could|would)\s+you\s+(?:do|take|go|sell)\b[^.?!\d]{0,30}?\d/i,
  // Spanish and Portuguese: descuento, rebaja, último precio, más barato / desconto, mais barato.
  /\b(?:descuento|rebaja|rebajar|desconto|abaixar)\b|(?:^|\s)[uú]ltimo\s+(?:precio|pre[cç]o)\b|\bm[aá]s\s+barato\b|\bmais\s+barato\b/i,
];

/** « Dernier prix ? », « une remise ? », « faites-moi la robe à 100 », « best price? », « un descuento? ». */
export function negotiates(text: string): boolean {
  return NEGOTIATION.some((re) => re.test(text));
}

const ORDER_CLAIM =
  /\bcommande\s+(?:a\s+(?:bien\s+)?[ée]t[ée]\s+|est\s+(?:bien\s+)?)?(?:cr[ée]{2}e?|enregistr[ée]e?|confirm[ée]e?|valid[ée]e?|pass[ée]e?)\b|\border\s+(?:has\s+been\s+|is\s+)?(?:created|placed|confirmed)\b|\bpedido\s+(?:ha\s+sido\s+|fue\s+|foi\s+|est[aá]\s+)?(?:creado|creada|criado|confirmado|confirmada|registrado|registrada)\b/i;

/** « Commande créée avec succès », « your order is confirmed », « su pedido fue creado ». */
export function claimsOrder(text: string): boolean {
  return ORDER_CLAIM.test(text);
}
