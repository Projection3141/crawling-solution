const MAX_NEW_PRODUCT_IDS = 50;

function parseNewProductIds(value) {
  const entries = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  if (!entries.length || entries.length > MAX_NEW_PRODUCT_IDS) {
    throw new Error("상품번호는 한 번에 1~50개까지 입력하세요.");
  }
  const ids = entries.map(entry => String(entry).trim());
  if (ids.some(id => !/^[1-9]\d*$/.test(id))) {
    throw new Error("상품번호는 숫자로 입력하고 쉼표(,)로 구분하세요. 빈 항목은 입력할 수 없습니다.");
  }
  return [...new Set(ids)];
}

module.exports = { MAX_NEW_PRODUCT_IDS, parseNewProductIds };
