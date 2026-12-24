const GREETINGS = new Set(["ehi", "ei", "hey", "hei", "e"]);
const FILLERS = new Set(["ok", "okay", "ciao", "oh"]);
const ALIASES = new Set(["enclave", "encalve", "enclav", "enclabe", "enclaves", "encleiv", "enclaiv", "enclaive", "encleve", "enklave", "inclave", "incleiv", "anclave", "enclava"]);

function editDistance(left, right) {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    let diagonal = previous[0];
    previous[0] = i;
    for (let j = 1; j <= right.length; j++) {
      const above = previous[j];
      previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (left[i - 1] === right[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return previous[right.length];
}

function isWakeToken(token) {
  return ALIASES.has(token) || (token.length >= 5 && token.length <= 9 && editDistance(token, "enclave") <= 2);
}

export function parseEnclaveWakePrefix(value) {
  const words = String(value || "").toLocaleLowerCase("it-IT").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (!words.length) return { matched: false, remainder: "" };
  let nameIndex = GREETINGS.has(words[0]) ? 1 : 0;
  if (nameIndex === 0 && FILLERS.has(words[0]) && GREETINGS.has(words[1])) nameIndex = 2;
  const candidate = words[nameIndex] || "";
  const remainder = words.slice(nameIndex + 1).join(" ");
  if (/^(?:ai|ia|a i|ei ai)$/.test(remainder)) return { matched: false, remainder: "" };
  return { matched: isWakeToken(candidate), remainder };
}

export function shouldPromptForWake(wake) {
  return wake?.matched === true && !String(wake.remainder || "").trim();
}
