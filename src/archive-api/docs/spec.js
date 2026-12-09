"use strict";

const { requestSchemas } = require("../validation");
const { autoSignupErrors, collectionErrors, shippingCollectTimeoutMs, shippingErrors,
  translationTimeoutMs, translationWorkerErrors } = require("../collect-products");
const { createProduct } = require("../../utils/product-schema");

const ref = name => ({ $ref: `#/components/schemas/${name}` });
const string = { type: "string" };
const nullableString = { type: ["string", "null"] };
const nullableNumber = { type: ["number", "null"] };
const timestamp = { type: ["string", "null"], format: "date-time" };
const stringList = { type: "array", items: string };
const quantity = { type: ["integer", "null"], minimum: 0, description: "마지막 확인 수량. 미확인은 null입니다." };
const isSoldOut = { type: ["boolean", "null"], description: "상품은 saleStatus, 옵션은 status가 SOLD_OUT이면 true, ON_SALE이면 false입니다. HIDDEN, 빈 값 및 그 밖의 상태는 null입니다." };
const site = { type: "string", enum: ["cheonyu", "ccdome"] };
const view = { type: "string", enum: ["full", "inventory"], default: "full" };
const optionFields = { id: string, sku: string, nameKo: string, status: string, stockQuantity: quantity, isSoldOut };
const optionInventory = { type: "object", properties: optionFields, required: Object.keys(optionFields) };
const fullOptionFields = {
  ...optionFields, barcode: nullableString, name: string, nameJa: string, nameEn: string, additionalPrice: nullableNumber,
};
const inventoryFields = {
  id: string, sourceMall: site, saleStatus: string, stockStatus: string,
  stockQuantity: quantity, isSoldOut, updatedAt: timestamp,
  options: { type: "array", items: optionInventory },
};
const inventory = { type: "object", properties: inventoryFields, required: Object.keys(inventoryFields) };
const category = Object.fromEntries(["depth1", "depth2", "depth3", "depth4", "depth5"].map(key => [key, nullableString]));
const productFields = {
  ...inventoryFields, nameKo: string, nameJa: string, nameEn: string, sku: string, slug: string, type: string,
  status: string, createdAt: timestamp, currency: string, brandId: nullableString, barcode: nullableString,
  hsCode: nullableString, special: nullableString, categoryId: nullableString, subcategoryId: { type: ["string", "integer", "null"] },
  category: { type: "object", properties: category, required: Object.keys(category) },
  descriptionKo: string, descriptionJa: string, descriptionEn: string, thumbnailUrl: string,
  imageUrls: stringList, descriptionImageUrls: stringList, badges: { type: "array", items: {} },
  specs: { type: "array", items: { type: "object" } },
  salePrice: nullableNumber, originalPrice: nullableNumber, wholesalePrice: nullableNumber,
  yenWholesalePrice: nullableNumber, yenOriginalsalePrice: nullableNumber, discountRate: nullableNumber,
  lowStockThreshold: nullableNumber, rating: nullableNumber, reviewCount: nullableNumber, salesCount: nullableNumber,
  sortOrder: nullableNumber, version: nullableNumber, viewCount: nullableNumber, wholesaleEnabled: { type: "boolean" },
  options: { type: "array", items: { type: "object", properties: fullOptionFields, required: Object.keys(fullOptionFields) } },
};
const product = {
  type: "object", properties: productFields, required: Object.keys(productFields),
  description: "아카이브에 저장된 상품과 옵션입니다. 이전 자료는 nameKo 등 문자열이 비어 있거나 수집되지 않은 가격이 null일 수 있습니다.",
};
const envelope = schema => ({ type: "object", required: ["data"], properties: { data: schema } });
const lookupResponse = {
  type: "object", required: ["data", "missingIds"],
  properties: {
    data: { type: "array", items: { anyOf: [ref("Product"), ref("Inventory")] } },
    missingIds: { type: "array", items: string, description: "조회 범위 어디에서도 찾지 못한 ID입니다." },
  },
};
const exampleInventory = {
  id: "95371", sourceMall: "cheonyu", saleStatus: "ON_SALE", stockStatus: "IN_STOCK",
  stockQuantity: 12, isSoldOut: false, updatedAt: "2026-12-01T00:00:00.000Z", options: [],
};
const exampleProduct = { ...createProduct("95371"), ...exampleInventory, sku: "CHEONYU-95371",
  nameKo: "예시 상품", salePrice: 1200, currency: "KRW", createdAt: "2026-11-30T00:00:00.000Z" };
const exampleLookup = { data: [exampleInventory], missingIds: ["99999"] };
const translationRuleFields = {
  id: ref("TranslationRuleId"), createdAt: { type: "string", format: "date-time" },
  sourceText: string, targetLanguage: { type: "string", enum: ["ja", "en"] }, instruction: string,
};
const count = description => ({ type: "integer", minimum: 0, description });
const retranslation = { type: "object", required: ["matched", "updated", "unchanged", "failed", "skipped"], properties: {
  matched: count("처음 검색된 상품 수입니다."),
  updated: count("번역 필드가 갱신된 상품 수입니다."),
  unchanged: count("번역 결과가 기존 값과 같은 상품 수입니다."),
  failed: count("번역을 반영하지 못한 상품 수입니다."),
  skipped: count("재번역 도중 삭제되거나 검색 조건에서 벗어난 상품 수입니다."),
  error: { type: "string", description: "수집 아카이브 동기화가 보류된 경우의 안내입니다." },
} };
const exampleRuleBody = {
  sourceText: "사과",
  targetLanguage: "ja",
  instruction: "‘사과’가 과일을 뜻할 때만 일본어로 ‘林檎’로 표기하세요. ‘사과드립니다’처럼 사죄를 뜻하거나 ‘독사과에 속한다’처럼 생물 분류를 나타내는 경우에는 문맥에 맞게 번역하세요.",
};
const exampleRule = { id: "bd0272e2-e97a-4df1-ad75-18a14156c4a4", createdAt: "2026-12-03T00:00:00.000Z", ...exampleRuleBody };
const exampleRuleAdd = { data: exampleRule, reapplied: false,
  retranslation: { matched: 34, updated: 32, unchanged: 2, failed: 0, skipped: 0 } };
const responses = {
  400: "경로, 쿼리 또는 본문 값이 올바르지 않습니다.", 401: "토큰이 없거나 유효 기간 만료 또는 폐기되었습니다.",
  403: "쓰기 권한이 필요합니다.", 404: "대상 상품 또는 옵션을 찾을 수 없습니다.",
  409: "같은 사이트에 해당 ID가 이미 있습니다.", 413: "JSON 본문이 1 MiB를 초과했습니다.",
  415: "본문의 Content-Type을 application/json으로 지정하세요.", 422: "해당 사이트 또는 상품에서 요청한 수집 방식을 지원하지 않습니다.",
  500: "서버에서 요청을 처리하지 못했습니다.", 502: "쇼핑몰에서 상품 수집을 완료하지 못했습니다.",
  503: "아카이브에 일시적으로 접근할 수 없습니다. 잠시 뒤 다시 시도하세요.",
};
const errorCodes = {
  400: "INVALID_REQUEST", 401: "UNAUTHENTICATED", 403: "FORBIDDEN", 404: "NOT_FOUND", 409: "CONFLICT",
  413: "PAYLOAD_TOO_LARGE", 415: "UNSUPPORTED_MEDIA_TYPE", 422: "UNSUPPORTED_WORKFLOW",
  500: "INTERNAL_ERROR", 502: "COLLECTION_FAILED", 503: "SERVICE_UNAVAILABLE",
};

function operation(id, title, description, {
  output, example, parameters = [], request, body, write = false, created = false,
  errors = [], errorDescriptions = {}, workflowErrors = {}, successDescription,
  tag = write ? "등록·수정" : "조회",
}) {
  const successStatus = created ? "201" : "200";
  const success = { description: successDescription || (created ? "상품 등록 완료" : "요청 성공"), content: {
    "application/json": { schema: ref(output), example },
  } };
  const codes = [400, 401, ...(write ? [403] : []), ...(request ? [413, 415] : []), ...errors, 500, 503];
  const result = {
    operationId: id, summary: title, description, parameters,
    tags: [tag], "x-scope": write ? "write" : "read",
    responses: { [successStatus]: success, ...Object.fromEntries(codes.map(status => {
      const message = errorDescriptions[status] || responses[status];
      const examples = Object.entries(tag === "단건 수집" ? collectionErrors : workflowErrors)
        .filter(([, [httpStatus]]) => httpStatus === status)
        .map(([code, [, detail]]) => [code, { value: { error: { code, message: detail } } }]);
      if (status === 403 && examples.length) examples.unshift(["FORBIDDEN", { value: { error: { code: "FORBIDDEN", message } } }]);
      const media = examples.length ? { examples: Object.fromEntries(examples) }
        : { example: { error: { code: errorCodes[status], message } } };
      return [status, { description: message, content: { "application/json": { schema: ref("Error"), ...media } } }];
    })) },
  };
  if (request) result.requestBody = { required: true, content: {
    "application/json": tag === "단건 수집" ? collectionBody : { schema: ref(request), example: body },
  } };
  return result;
}

const siteParam = { name: "site", in: "path", required: true, schema: site };
const idParam = { name: "id", in: "path", required: true, schema: ref("ProductId"), example: "95371" };
const params = [siteParam, idParam];
const lookup = {
  output: "LookupResponse", example: exampleLookup, request: "Lookup",
  body: { ids: ["95371", "99999"], view: "inventory" },
};
const sampleAccount = { id: "<ACCOUNT_ID>", password: "<ACCOUNT_PASSWORD>" };
const sampleProxy = { server: "http://proxy.example:8080", username: "<PROXY_USERNAME>", password: "<PROXY_PASSWORD>" };
const collectionBody = {
  schema: { anyOf: [ref("CollectCheonyu"), ref("CollectCcdome")],
    description: "천유의 CollectCheonyu 요청은 앱에서 천유에 사용할 수 있는 가장 최근 등록 계정으로 처리합니다. 과자생각의 CollectCcdome 요청에는 등록 계정 자격 정보를 보냅니다. DataImpulse는 앱에 등록된 주소와 인증 정보를 보내면 수집앱이 요청마다 새 스티키 포트를 할당합니다. 출구 IP가 바뀌어도 같은 포트에서 수집을 계속합니다.",
    "x-site-schemas": { cheonyu: ref("CollectCheonyu"), ccdome: ref("CollectCcdome") } },
  examples: {
    cheonyu: { summary: "천유 · 등록 프록시 필수", value: { id: "95371", proxy: sampleProxy } },
    ccdome: { summary: "과자생각 · 직접 연결", value: { id: "1000005467", account: sampleAccount } },
    ccdomeProxy: { summary: "과자생각 · 등록 프록시 사용", value: { id: "1000005467", account: sampleAccount, proxy: sampleProxy } },
  },
};
const collect = {
  tag: "단건 수집", write: true, request: true, parameters: [siteParam],
  errors: [404, 409, 422, 502], errorDescriptions: {
    404: "아카이브에 등록된 상품이 없거나 쇼핑몰에서 해당 ID와 일치하는 상품을 찾을 수 없습니다.",
    409: "같은 사이트의 단건 수집이 진행 중입니다. 완료된 뒤 다시 요청하세요.",
    503: "Mall Collector 앱의 서버 연결 및 아카이브 버전, 등록 계정·프록시를 읽을 수 있는지 확인하세요.",
  },
};
const base = "/api/v1";
const item = `${base}/{site}/products/{id}`;
const rules = `${base}/translation-rules`;
const ruleIdParam = { name: "id", in: "path", required: true, schema: ref("TranslationRuleId"), example: exampleRule.id };
const ruleTag = "번역 규칙";
const translationLimitMinutes = translationTimeoutMs / 60_000;
const addRule = operation("addTranslationRule", "번역 규칙 추가",
  `상품명, 설명, 옵션명 또는 번역 대상 스펙에 검색 단어가 포함된 상품을 지정 언어로 재번역합니다. 같은 언어의 최신 규칙과 입력 내용이 같으면 기존 규칙을 다시 적용합니다. 같은 PC에서 연결된 Mall Collector 앱이 요청을 처리하며, 처리 제한 시간은 ${translationLimitMinutes}분입니다. 재번역할 대상이 있으면 앱에 등록된 OpenAI 프로필을 사용합니다. 선택 필드 openAiProfileId에는 openai_<UUID> 형식의 등록 프로필 ID를 지정합니다. 생략하면 첫 번째 등록 프로필을 사용합니다.`, {
    tag: ruleTag, write: true, created: true, request: "TranslationRuleCreate", body: exampleRuleBody,
    output: "TranslationRuleAddResponse", example: exampleRuleAdd, successDescription: "새 번역 규칙 저장 완료",
    errors: [502], errorDescriptions: {
      502: "상품 재번역 실패 또는 처리 제한 시간 초과입니다.",
      503: "Mall Collector 앱의 연결 상태와 등록 OpenAI 프로필을 확인하세요.",
    },
    workflowErrors: {
      ...translationWorkerErrors,
      APP_WORKER_DISCONNECTED: collectionErrors.APP_WORKER_DISCONNECTED,
      APP_ARCHIVE_MISMATCH: collectionErrors.APP_ARCHIVE_MISMATCH,
    },
  });
addRule.responses["201"].headers = {
  Location: { description: "생성된 규칙의 경로입니다.", schema: string, example: `${rules}/${exampleRule.id}` },
};
addRule.responses["200"] = { description: "등록된 규칙 재적용 완료", content: {
  "application/json": { schema: ref("TranslationRuleAddResponse"), example: { ...exampleRuleAdd, reapplied: true } },
} };

const desktopConnectionErrors = {
  APP_WORKER_DISCONNECTED: collectionErrors.APP_WORKER_DISCONNECTED,
  APP_ARCHIVE_MISMATCH: collectionErrors.APP_ARCHIVE_MISMATCH,
};
const startSignup = operation("startAutoSignup", "천유 계정 자동생성 시작",
  "같은 PC에서 연결된 Mall Collector 앱의 자동생성 예약을 활성화합니다. weeklyCount에 1 이상의 정수를 보내 주간 목표를 설정하세요. 본문을 생략하면 저장된 주간 목표로 재개합니다. 이번 주 성공 건수를 이어서 사용하며, 응답은 예약 활성화를 확인합니다.", {
    write: true, request: "AutoSignupStart", body: { weeklyCount: 3 },
    output: "AutoSignupStartResponse", example: { data: { enabled: true } }, errors: [409],
    errorDescriptions: {
      409: "저장된 주간 목표가 없거나 진행 중인 자동생성이 끝날 때까지 설정을 바꿀 수 없습니다.",
      503: "Mall Collector 앱에서 예약 시작을 확인할 수 없습니다.",
    },
    workflowErrors: {
      ...desktopConnectionErrors,
      APP_AUTO_SIGNUP_BUSY: autoSignupErrors.APP_AUTO_SIGNUP_BUSY,
      APP_AUTO_SIGNUP_TARGET_REQUIRED: autoSignupErrors.APP_AUTO_SIGNUP_TARGET_REQUIRED,
      APP_AUTO_SIGNUP_START_UNAVAILABLE: autoSignupErrors.APP_AUTO_SIGNUP_START_UNAVAILABLE,
    },
  });
startSignup.requestBody.required = false;

const stopSignup = operation("stopAutoSignup", "천유 계정 자동생성 중지",
  "같은 PC에서 연결된 Mall Collector 앱의 다음 자동생성 예약을 중지합니다. 본문 없이 요청하세요. 이미 시작된 작업은 완료될 수 있습니다. 이미 중지된 상태에서도 같은 결과를 반환합니다.", {
    write: true, output: "AutoSignupStopResponse", example: { data: { enabled: false } },
    errorDescriptions: { 503: "Mall Collector 앱에서 예약 중지를 확인할 수 없습니다." },
    workflowErrors: {
      ...desktopConnectionErrors,
      APP_AUTO_SIGNUP_STOP_UNAVAILABLE: autoSignupErrors.APP_AUTO_SIGNUP_STOP_UNAVAILABLE,
    },
  });

const shipping = `${base}/kse/shipping`;
const shippingTag = "KSE 운송정보";
const shippingLimitMinutes = shippingCollectTimeoutMs / 60_000;
const setShippingAutoSend = operation("setShippingAutoSend", "KSE 자동 전송 설정",
  "같은 PC에서 연결된 Mall Collector 앱의 운송정보 서버 전송을 설정합니다. enabled를 true로 바꾸면 즉시 조회를 시작하고 작업이 끝날 때마다 1시간 후 다시 조회합니다. false는 다음 자동 조회와 자동 전송을 중지하며 이미 진행 중인 요청은 완료될 수 있습니다. 응답은 앱의 설정 적용을 확인합니다.", {
    tag: shippingTag, write: true, request: "ShippingAutoSend", body: { enabled: true },
    output: "ShippingAutoSendResponse", example: { data: { enabled: true } },
    errorDescriptions: { 503: "Mall Collector 앱에서 운송정보 자동 전송 설정을 확인할 수 없습니다." },
    workflowErrors: { ...desktopConnectionErrors, APP_SHIPPING_UNAVAILABLE: shippingErrors.APP_SHIPPING_UNAVAILABLE },
  });
const collectShipping = operation("collectAndSendShipping", "KSE 운송정보 1회 수집·전송",
  `본문 없이 요청하세요. Mall Collector 앱이 KSE 운송정보를 조회하고 배송상태 아카이브를 앱에 설정된 Upload API URL로 전송합니다. 자동 전송이 꺼져 있어도 실행할 수 있습니다. KSE 로그인이 필요하면 앱이 연 브라우저에서 로그인하세요. 성공 응답은 백엔드 전송 완료를 확인하며 요청 제한은 ${shippingLimitMinutes}분입니다.`, {
    tag: shippingTag, write: true, output: "ShippingCollectResponse", example: { data: { count: 42 } },
    successDescription: "배송상태 아카이브 전송 완료",
    errors: [409, 502], errorDescriptions: {
      409: "운송정보 작업이 진행 중입니다.",
      502: "KSE 수집 또는 백엔드 전송 실패, 또는 요청 제한 시간 초과입니다.",
      503: "Mall Collector 앱의 연결 상태를 확인하세요.",
    },
    workflowErrors: { ...desktopConnectionErrors, ...shippingErrors },
  });

const spec = {
  openapi: "3.1.0",
  info: { title: "Mall Collector 상품 아카이브 API", version: "1.0.0",
    description: "천유와 과자생각 아카이브에서 상품을 조회·등록·수정하고 상품 번역 규칙과 KSE 운송정보 전송을 관리합니다. 단건 수집 요청은 쇼핑몰에서 확인한 항목을 아카이브에 반영한 뒤 결과를 반환합니다. 각 요청의 Authorization 헤더에 발급받은 Bearer 토큰을 넣으세요." },
  servers: [{ url: "/" }], security: [{ BearerAuth: [] }],
  components: {
    securitySchemes: { BearerAuth: { type: "http", scheme: "bearer", description: "로컬 관리 페이지에서 발급됩니다. read는 GET 및 일괄 조회 POST에 사용할 수 있습니다. write는 모든 조회와 상품 등록·재고 수정·단건 수집·번역 규칙 변경·계정 자동생성·KSE 운송정보 전송에 사용할 수 있습니다." } },
    schemas: {
      ...requestSchemas, Product: product, Inventory: inventory, ProductResponse: envelope(ref("Product")),
      InventoryResponse: envelope(ref("Inventory")), LookupResponse: lookupResponse,
      AutoSignupStartResponse: envelope({ type: "object", required: ["enabled"], properties: { enabled: { const: true } } }),
      AutoSignupStopResponse: envelope({ type: "object", required: ["enabled"], properties: { enabled: { const: false } } }),
      ShippingAutoSendResponse: envelope({ type: "object", required: ["enabled"], properties: { enabled: { type: "boolean" } } }),
      ShippingCollectResponse: envelope({ type: "object", required: ["count"], properties: {
        count: { type: "integer", minimum: 1, description: "백엔드로 전송한 배송상태 아카이브의 행 수입니다." },
      } }),
      TranslationRule: { type: "object", properties: translationRuleFields, required: Object.keys(translationRuleFields) },
      TranslationRulesResponse: envelope({ type: "array", items: ref("TranslationRule") }),
      TranslationRuleAddResponse: { type: "object", required: ["data", "reapplied", "retranslation"], properties: {
        data: ref("TranslationRule"), reapplied: { type: "boolean" }, retranslation,
      } },
      TranslationRuleDeleteResponse: envelope({ type: "object", required: ["id"], properties: { id: ref("TranslationRuleId") } }),
      Error: { type: "object", required: ["error"], properties: {
        error: { type: "object", required: ["code", "message"], properties: {
          code: string, message: string,
          stage: { type: "string", description: "수집앱이 보고한 마지막 진행 단계가 있으면 함께 반환합니다." },
        } },
      } },
    },
  },
  paths: {
    [item]: {
      get: operation("getProduct", "상품 정보 조회", "해당 사이트의 상품 정보, 가격과 옵션별 재고를 조회합니다.",
        { parameters: params, output: "ProductResponse", example: { data: exampleProduct }, errors: [404] }),
      post: operation("createProduct", "상품 등록", "경로에 사이트와 상품 ID를 지정합니다. 본문에는 nameKo가 필요합니다.",
        { parameters: params, write: true, created: true, request: "ProductCreate",
          body: { nameKo: "예시 상품", salePrice: 1200, saleStatus: "ON_SALE", stockQuantity: 12 },
          output: "ProductResponse", example: { data: { ...exampleProduct, updatedAt: null } }, errors: [409] }),
    },
    [`${item}/inventory`]: {
      get: operation("getInventory", "재고 조회", "상품과 옵션별 품절 여부, 마지막으로 확인한 재고 수량을 조회합니다.",
        { parameters: params, output: "InventoryResponse", example: { data: exampleInventory }, errors: [404] }),
      put: operation("updateInventory", "재고·품절 수정", "지정한 항목만 갱신합니다. 품절 여부만 보내면 기존 수량을 보존합니다. 옵션은 기존 옵션 ID로 지정합니다. 옵션만 수정하면 상위 상품의 수량과 판매 상태는 그대로 유지됩니다.",
        { parameters: params, write: true, request: "InventoryUpdate", body: { stockQuantity: 12, isSoldOut: false },
          output: "InventoryResponse", example: { data: exampleInventory }, errors: [404] }),
    },
    [`${base}/{site}/products/lookup`]: {
      post: operation("lookupSite", "사이트별 일괄 조회", "한 사이트에서 상품 ID를 최대 100개 조회합니다. 읽기 토큰으로 사용할 수 있습니다.",
        { parameters: [siteParam], ...lookup }),
    },
    [`${base}/{site}/products/collect-stock`]: {
      post: operation("collectStock", "재고 수집", "등록된 상품 ID와 일치하는 상품을 확인하고 재고 응답을 반환합니다. 천유는 관측한 상품·옵션 재고를 반영합니다. 과자생각은 판매·품절 상태를 갱신하고, 해당 상품의 구매 불가 안내도 품절로 기록합니다. 정확한 수량은 기존 아카이브 값을 유지합니다. 수량 기록이 없으면 null입니다.",
        { ...collect, output: "InventoryResponse", example: { data: exampleInventory } }),
    },
    [`${base}/{site}/products/collect-info`]: {
      post: operation("collectInfo", "상품 정보 수집", "등록된 상품 ID 한 건의 상세정보를 수집하고 아카이브에 반영한 상품 전체를 반환합니다. 천유에서 옵션 확인을 위해 장바구니에 추가한 행은 확인 후 정리합니다. 과자생각에서 구매 불가 안내만 확인되면 품절로 기록하고 기존 상세 정보를 보존합니다.",
        { ...collect, output: "ProductResponse", example: { data: exampleProduct } }),
    },
    [`${base}/products`]: {
      get: operation("lookupId", "통합 조회", "두 사이트에서 같은 상품 ID를 찾습니다. 두 사이트에 모두 있으면 각각 반환합니다.",
        { parameters: [{ ...idParam, in: "query" }, { name: "view", in: "query", schema: view }],
          output: "LookupResponse", example: { data: [exampleProduct], missingIds: [] } }),
    },
    [`${base}/products/lookup`]: {
      post: operation("lookupAll", "통합 일괄 조회", "두 사이트에서 상품 ID를 최대 100개 조회합니다. 결과마다 sourceMall로 사이트를 구분합니다.", lookup),
    },
    [`${base}/cheonyu/auto-signup/start`]: { post: startSignup },
    [`${base}/cheonyu/auto-signup/stop`]: { post: stopSignup },
    [`${shipping}/auto-send`]: { post: setShippingAutoSend },
    [`${shipping}/collect-and-send`]: { post: collectShipping },
    [rules]: {
      get: operation("listTranslationRules", "번역 규칙 목록 조회", "가장 최근에 추가한 규칙부터 조회합니다.",
        { tag: ruleTag, output: "TranslationRulesResponse", example: { data: [exampleRule] } }),
      post: addRule,
    },
    [`${rules}/{id}`]: {
      delete: operation("deleteTranslationRule", "번역 규칙 삭제", "목록에서 확인한 규칙 ID를 지정합니다. 삭제한 규칙은 이후 번역 프롬프트에서 제외됩니다.",
        { tag: ruleTag, parameters: [ruleIdParam], write: true, output: "TranslationRuleDeleteResponse",
          example: { data: { id: exampleRule.id } }, errors: [404], errorDescriptions: { 404: "해당 번역 규칙을 찾을 수 없습니다." } }),
    },
  },
};

module.exports = spec;
