import test from "node:test";
import assert from "node:assert/strict";
import {
  getDeviceClass,
  getFilmDetailLayoutMetrics,
  getDetailActionGridMetrics,
  getPrimaryCtaMetrics,
  keepTrailingNumberWithTitle,
} from "./responsiveUiLogic.mjs";

test("getDeviceClass classifies phone, tablet/iPad, and TV accurately", () => {
  assert.equal(getDeviceClass({ width: 390, tvMode: false }), "phone");
  assert.equal(getDeviceClass({ width: 768, tvMode: false }), "tablet");
  assert.equal(getDeviceClass({ width: 1024, tvMode: false }), "tablet");
  assert.equal(getDeviceClass({ width: 390, tvMode: true }), "tv");
});

test("getPrimaryCtaMetrics returns compact phone height and bounded tablet/TV maxWidth", () => {
  const phone = getPrimaryCtaMetrics({ width: 390, tvMode: false });
  const tablet = getPrimaryCtaMetrics({ width: 820, tvMode: false });
  const tv = getPrimaryCtaMetrics({ width: 1280, tvMode: true });
  assert.ok(phone.minHeight <= 48 && phone.titleSize <= 14);
  assert.equal(phone.maxWidth, undefined);
  assert.ok(tablet.minHeight > phone.minHeight && tablet.maxWidth === 440);
  assert.ok(tv.minHeight >= tablet.minHeight && tv.maxWidth === undefined);
});

// Text widths below were measured with the app's own Cairo fonts
// (800ExtraBold / 700Bold / 600SemiBold / 400Regular) at the stated sizes:
//   title "مئة يوم من الخداع 100": 171.2 @17, 181.3 @18, 191.4 @19
//   CTA subtitle "تصفح المواسم والحلقات وابدأ المشاهدة فوراً": 181.0 @9.5
//   episode pill text "16 حلقة": 35.9 @10
//   stats title "الإحصائيات والتقييم العالمي": 149.4 @11.5, 155.9 @12
//   IMDb badge text "IMDb tt39201866": 73.0 @9.5
const TITLE_WIDTH = { 320: 171.2, 360: 181.3, 390: 191.4 };
const CTA_SUB_WIDTH = 181.0;
const PILL_TEXT_WIDTH = 35.9;
const MAL_TITLE_WIDTH = { 320: 149.4, 360: 155.9, 390: 155.9 };
const MAL_ID_WIDTH = 73.0;

test("detail header keeps the Arabic title on one line at 320/360/390", () => {
  for (const width of [320, 360, 390]) {
    const m = getFilmDetailLayoutMetrics({ width, tvMode: false });
    // infoRow: 16px padding each side, then cover, then gap; rest is text.
    const infoTextWidth = width - 32 - m.coverWidth - m.infoGap;
    assert.ok(
      infoTextWidth >= TITLE_WIDTH[width],
      `width ${width}: info text ${infoTextWidth} < title ${TITLE_WIDTH[width]}`,
    );
  }
});

test("watch CTA text column never overlaps the episode pill at 320/360/390", () => {
  for (const width of [320, 360, 390]) {
    const cta = getPrimaryCtaMetrics({ width, tvMode: false });
    // Outer wrapper pads 16 each side; button pads cta.paddingHorizontal.
    const buttonContent = width - 32 - 2 * cta.paddingHorizontal;
    // Pill: text + chevron (13) + inner gap (4) + horizontal padding.
    const pillWidth = PILL_TEXT_WIDTH + 13 + 4 + 2 * cta.pillPadH;
    // 8px gap between the text group and the pill; icon box + gap inside.
    const textWidth = buttonContent - pillWidth - 8 - cta.iconBoxSize - cta.gap;
    if (width === 320) {
      // Subtitle wraps to two full lines here (numberOfLines={2} in screen);
      // the column must still be wide enough for a readable half-sentence.
      assert.ok(textWidth >= 140, `width 320: CTA text column ${textWidth}`);
      assert.ok(textWidth * 2 >= CTA_SUB_WIDTH);
    } else {
      assert.ok(
        textWidth >= CTA_SUB_WIDTH,
        `width ${width}: CTA text ${textWidth} < subtitle ${CTA_SUB_WIDTH}`,
      );
    }
  }
});

test("stats card header and columns fit inside the card at 320/360/390", () => {
  for (const width of [320, 360, 390]) {
    const m = getFilmDetailLayoutMetrics({ width, tvMode: false });
    // Card: 16px margin each side, then malPadding inside.
    const inner = width - 32 - 2 * m.malPadding;
    // Header: stats title + 10px gap + IMDb badge (text + 8px padding/side).
    const headerWidth = MAL_TITLE_WIDTH[width] + 10 + MAL_ID_WIDTH + 16;
    assert.ok(headerWidth <= inner, `width ${width}: header ${headerWidth} > inner ${inner}`);
    // Three equal stat columns; widest sub-label is ~68.8px ("التقييم العالمي" @11,
    // 65.6 @10.5) and the movie sub-label wraps to two lines when needed.
    assert.ok(inner / 3 >= 84, `width ${width}: stat column ${inner / 3}`);
  }
});

test("tablet and TV keep the original detail sizes", () => {
  const tablet = getFilmDetailLayoutMetrics({ width: 820, tvMode: false });
  const tv = getFilmDetailLayoutMetrics({ width: 1280, tvMode: true });
  for (const m of [tablet, tv]) {
    assert.equal(m.coverWidth, 112);
    assert.equal(m.titleSize, 20);
    assert.equal(m.malPadding, 14);
  }
});

test("keepTrailingNumberWithTitle never leaves the number on its own line", () => {
  assert.equal(
    keepTrailingNumberWithTitle("مئة يوم من الخداع 100"),
    "مئة يوم من الخداع\u00A0100",
  );
  assert.equal(keepTrailingNumberWithTitle("Days of Deception"), "Days of Deception");
  assert.equal(keepTrailingNumberWithTitle(""), "");
  assert.equal(keepTrailingNumberWithTitle(null), "");
});

test("detail action buttons are one row of three like Anime NOVA on phone and TV", () => {
  for (const width of [320, 360, 390]) {
    const m = getDetailActionGridMetrics({ width, tvMode: false });
    assert.equal(m.columns, 3, `width ${width}`);
    assert.equal(m.rows, 1, `width ${width}`);
    assert.equal(m.flexWrap, "nowrap", `width ${width}`);
    assert.equal(m.gap, 10, `width ${width}`);
    // Grid pads 16 each side; three flex:1 buttons + two gaps fill the row.
    // At 360 each button is ~102px: icon 16 + gap 7 + the widest plain
    // label "التعليقات" (~58px @12 Cairo 700) fits; the rated label
    // "تقييمي (10/10)" shrinks via adjustsFontSizeToFit (min scale 0.8).
    const content = width - 32;
    const btn = (content - 2 * m.gap) / 3;
    assert.ok(btn >= 16 + 7 + 58, `width ${width}: button ${btn} too narrow`);
  }
  for (const opts of [{ width: 820, tvMode: false }, { width: 1280, tvMode: true }]) {
    const m = getDetailActionGridMetrics(opts);
    assert.equal(m.columns, 3);
    assert.equal(m.rows, 1);
    assert.equal(m.flexWrap, "nowrap");
  }
});
