const { normalizeStockStatus } = require("../../utils/inventory");
const { createProduct, applyProductSkus } = require("../../utils/product-schema");

function getSaleStatus({ soldOut, stockQuantity }) {
  if (soldOut === true || stockQuantity === 0) return "SOLD_OUT";
  if (soldOut === false || stockQuantity > 0) return "ON_SALE";
  return "";
}

function stockFields({ stockQuantity = null, stockQuantityLowerBound }) {
  return {
    stockQuantity,
    ...(stockQuantityLowerBound && stockQuantity !== null
      ? { stockQuantityLabel: `${stockQuantity}+` }
      : {}),
  };
}

function createOliveYoungProduct(id, detail, inventory) {
  const product = createProduct(id);
  const representativePrice = detail.salePrice ?? null;
  const salePrice = inventory.options.length ? representativePrice : inventory.price ?? representativePrice;
  const options = inventory.options.map(option => {
    const price = option.price ?? null;
    return {
      id: option.id || "",
      sku: "",
      barcode: null,
      name: "",
      nameKo: `${detail.nameKo} ${option.title || ""}`.trim(),
      nameJa: "",
      nameEn: "",
      additionalPrice: price === null || representativePrice === null ? null : price - representativePrice,
      salePrice: price,
      ...stockFields(option),
      status: getSaleStatus(option),
    };
  });

  const stock = options.length
    ? {
      stockQuantity: options.every(option => option.stockQuantity !== null)
        ? options.reduce((total, option) => total + option.stockQuantity, 0)
        : null,
      stockQuantityLowerBound: options.some(option => option.stockQuantityLabel),
    }
    : inventory;
  let saleStatus = getSaleStatus(inventory);
  if (options.length) {
    if (options.some(option => option.status === "ON_SALE")) saleStatus = "ON_SALE";
    else saleStatus = options.every(option => option.status === "SOLD_OUT") ? "SOLD_OUT" : "";
  }

  let stockStatus = "";
  if (saleStatus === "SOLD_OUT") stockStatus = "OUT_OF_STOCK";
  else if (stock.stockQuantity != null) {
    stockStatus = normalizeStockStatus({ maxStock: stock.stockQuantity, lowStockThreshold: product.lowStockThreshold });
  }

  return applyProductSkus({
    ...product,
    ...detail,
    sourceMall: "oliveyoung",
    salePrice,
    saleStatus,
    stockStatus,
    ...stockFields(stock),
    options,
  });
}

module.exports = { createOliveYoungProduct };
