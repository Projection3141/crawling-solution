const { ARCHIVE_DIRECTORY, EXCHANGE_ARCHIVE_PATH, SHIPPING_ARCHIVE_PATH } = require("./archive-layout");

const ARCHIVE_TYPES = Object.freeze({
  integrated: "통합 아카이브",
  cheonyu: "수집(천유) 아카이브",
  ccdome: "수집(과자) 아카이브",
  exchange: "환율 아카이브",
  shipping: "배송상태 아카이브",
});

module.exports = {
  ARCHIVE_DIRECTORY, ARCHIVE_TYPES, EXCHANGE_ARCHIVE_PATH, SHIPPING_ARCHIVE_PATH,
};
