const { z } = require("zod");
const { normalizeProxyCredentials } = require("../config");

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
const productId = identifier.regex(/^(?!(?:lookup|collect-stock|collect-info)$)/, "예약된 API 경로는 상품 ID로 사용할 수 없습니다.");
const quantity = z.number().int().nonnegative().nullable();
const price = z.number().nonnegative().nullable();
const label = z.string().max(2000);
const description = z.string().max(100000);
const saleStatus = z.enum(["ON_SALE", "SOLD_OUT", "HIDDEN"]);
const optionStatus = z.enum(["ON_SALE", "SOLD_OUT"]);
const view = z.enum(["full", "inventory"]);
const hasOneStatus = (record) => record.isSoldOut === undefined
  || (record.saleStatus === undefined && record.status === undefined);
const distinctOptions = (options) => new Set(options.map((option) => option.id)).size === options.length;

const option = z.strictObject({
  id: identifier,
  name: label.optional(),
  nameKo: label.optional(),
  nameJa: label.optional(),
  nameEn: label.optional(),
  barcode: label.nullable().optional(),
  additionalPrice: z.number().optional(),
  stockQuantity: quantity.optional(),
  status: optionStatus.optional(),
  isSoldOut: z.boolean().optional(),
}).refine(hasOneStatus, "status와 isSoldOut 중 하나를 지정하세요.");

const create = z.strictObject({
  nameKo: label.trim().min(1),
  nameJa: label.optional(),
  nameEn: label.optional(),
  descriptionKo: description.optional(),
  descriptionJa: description.optional(),
  descriptionEn: description.optional(),
  brandId: label.optional(),
  barcode: label.nullable().optional(),
  hsCode: label.nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  originalPrice: price.optional(),
  wholesalePrice: price.optional(),
  salePrice: price.optional(),
  lowStockThreshold: z.number().int().nonnegative().optional(),
  discountRate: z.number().min(0).max(100).nullable().optional(),
  thumbnailUrl: label.optional(),
  imageUrls: z.array(label).optional(),
  descriptionImageUrls: z.array(label).optional(),
  category: z.strictObject(Object.fromEntries(
    ["depth1", "depth2", "depth3", "depth4", "depth5"].map((key) => [key, label.nullable().optional()]),
  )).optional(),
  categoryId: z.string().regex(/^(?=\d*[1-9])\d+$/).nullable().optional(),
  special: label.nullable().optional(),
  specs: z.array(z.record(z.string(), z.union([label, z.number(), z.null()]))).optional(),
  stockQuantity: quantity.optional(),
  saleStatus: saleStatus.optional(),
  isSoldOut: z.boolean().optional(),
  options: z.array(option).refine(distinctOptions, "옵션 ID는 중복될 수 없습니다.").optional(),
}).refine(hasOneStatus, "saleStatus와 isSoldOut 중 하나를 지정하세요.");

const optionUpdate = z.strictObject({
  id: identifier,
  stockQuantity: quantity.optional(),
  isSoldOut: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 1, "변경할 옵션 재고나 품절 여부를 지정하세요.");
const update = z.strictObject({
  stockQuantity: quantity.optional(),
  isSoldOut: z.boolean().optional(),
  options: z.array(optionUpdate).min(1).refine(distinctOptions, "옵션 ID는 중복될 수 없습니다.").optional(),
}).refine((value) => Object.keys(value).length > 0, "변경할 재고나 품절 여부를 지정하세요.");
const lookup = z.strictObject({
  ids: z.array(productId).min(1).max(100).refine((ids) => new Set(ids).size === ids.length, "상품 ID는 중복될 수 없습니다."),
  view: view.optional(),
});

const cleanText = (limit) => z.string().max(limit).regex(/^[^\r\n\x00]*$/);
const account = z.strictObject({
  id: cleanText(512).trim().min(1), password: cleanText(2048).min(1).meta({ format: "password", writeOnly: true }),
});
const proxy = z.strictObject({
  server: cleanText(2048).trim().min(1), username: cleanText(512).trim(),
  password: cleanText(2048).meta({ format: "password", writeOnly: true }),
}).refine(value => {
  try { normalizeProxyCredentials(value, "프록시"); return true; } catch { return false; }
}, "앱의 프록시 서버 및 인증 형식을 확인하세요.");
const collectId = z.string().regex(/^[1-9][0-9]{0,127}$/);
const translationRuleCreate = z.strictObject({
  sourceText: z.string().trim().min(1).max(250),
  targetLanguage: z.enum(["ja", "en"]),
  instruction: z.string().trim().min(1).max(2000),
  openAiProfileId: z.string().trim().regex(/^openai_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/).optional(),
});
const schemas = {
  ProductId: productId, ProductCreate: create, InventoryUpdate: update, Lookup: lookup,
  CollectCheonyu: z.strictObject({
    id: collectId,
    account: account.optional().meta({ deprecated: true, description: "천유 계정은 수집 앱에서 선택합니다. 이 필드는 호환성을 위해 허용합니다." }),
    proxy,
  }),
  CollectCcdome: z.strictObject({ id: collectId, account, proxy: proxy.optional() }),
  TranslationRuleId: z.uuidv4(), TranslationRuleCreate: translationRuleCreate,
  AutoSignupStart: z.strictObject({ weeklyCount: z.int().positive().optional() }),
  ShippingAutoSend: z.strictObject({ enabled: z.boolean() }),
};

function validateCollection(site, value) {
  const schema = site === "cheonyu" ? schemas.CollectCheonyu : schemas.CollectCcdome;
  const result = schema.safeParse(value);
  if (result.success) {
    if (site !== "cheonyu") return result.data;
    const { id, proxy } = result.data;
    return { id, proxy };
  }
  // Zod can quote arbitrary extra keys. Echo only field paths declared in this schema.
  const field = result.error.issues[0].path.join(".");
  const message = field ? field + " 값을 확인하세요." : "재수집 요청의 필드와 필수 값을 확인하세요.";
  throw Object.assign(new Error(message), { statusCode: 400 });
}

function validateTranslationRule(value) {
  const result = schemas.TranslationRuleCreate.safeParse(value);
  if (result.success) return result.data;
  const field = result.error.issues[0].path.join(".");
  const message = field ? field + " 값을 확인하세요." : "번역 규칙 요청의 필드와 필수 값을 확인하세요.";
  throw Object.assign(new Error(message), { statusCode: 400 });
}

const requestSchemas = Object.fromEntries(Object.entries(schemas).map(([key, schema]) => {
  const { $schema, ...definition } = z.toJSONSchema(schema, { io: "input" });
  return [key, definition];
}));
// JSON Schema cannot infer these constraints from Zod's custom refinements.
requestSchemas.Lookup.properties.ids.uniqueItems = true;
requestSchemas.InventoryUpdate.minProperties = 1;
requestSchemas.InventoryUpdate.properties.options.items.minProperties = 2;
requestSchemas.ProductCreate.not = { required: ["saleStatus", "isSoldOut"] };
requestSchemas.ProductCreate.properties.options.items.not = { required: ["status", "isSoldOut"] };

function validate(schema, value) {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue.path.join(".") || "요청";
  throw Object.assign(new Error(`${field} 값이 올바르지 않습니다. ${issue.message}`), { statusCode: 400 });
}

module.exports = { schemas, requestSchemas, validate, validateCollection, validateTranslationRule, view };
