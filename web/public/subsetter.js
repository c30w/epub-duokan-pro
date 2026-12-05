// subsetter.js - 基于 HarfBuzz WASM 的浏览器端 OTF/TTF 精准字体子集化引擎

const HB_MEMORY_MODE_READONLY = 1;
const HB_SUBSET_SETS_NAME_ID = 4;
const HB_SUBSET_SETS_LAYOUT_FEATURE_TAG = 6;
const HB_SUBSET_FLAGS_NOTDEF_OUTLINE = 0x00000010;

let hbExportsPromise = null;

/**
 * 懒加载并初始化 harfbuzz-subset.wasm
 * @param {string} wasmUrl
 */
export async function initSubsetter(wasmUrl = './vendor/harfbuzz-subset.wasm') {
  if (!hbExportsPromise) {
    hbExportsPromise = (async () => {
      const resp = await fetch(wasmUrl);
      if (!resp.ok) {
        throw new Error(`无法加载字体子集化内核 (${resp.status}): ${wasmUrl}`);
      }
      const bytes = await resp.arrayBuffer();
      const { instance } = await WebAssembly.instantiate(bytes, {
        env: {
          emscripten_notify_memory_growth: () => {}
        }
      });
      return instance.exports;
    })();
  }
  return hbExportsPromise;
}

/**
 * 按指定文本字符集对 OTF / TTF 字体进行精准裁剪（保留全部 OpenType 排版特性与名称表）
 * @param {Uint8Array} fontBytes 原始字体字节数组
 * @param {string} charsText 需要保留的字符集合文本
 * @returns {Promise<Uint8Array>} 子集化后的字体字节数组
 */
export async function subsetFont(fontBytes, charsText) {
  const hb = await initSubsetter();
  const ptr = hb.malloc(fontBytes.byteLength);
  if (!ptr) {
    throw new Error('WASM 内存分配失败，请尝试减少并发或刷新页面重试');
  }

  let blob = 0;
  let face = 0;
  let input = 0;
  let subsetFace = 0;
  let outBlob = 0;

  try {
    new Uint8Array(hb.memory.buffer, ptr, fontBytes.byteLength).set(fontBytes);
    blob = hb.hb_blob_create(ptr, fontBytes.byteLength, HB_MEMORY_MODE_READONLY, 0, 0);
    face = hb.hb_face_create(blob, 0);
    hb.hb_blob_destroy(blob);
    blob = 0;

    input = hb.hb_subset_input_create_or_fail();
    if (!input) {
      throw new Error('无法创建 HarfBuzz 子集化输入对象');
    }

    hb.hb_subset_input_set_flags(input, HB_SUBSET_FLAGS_NOTDEF_OUTLINE);

    // 保留全部 OpenType 排版特性（竖排、字距、标点挤压等）与完整 name 表
    const layoutSet = hb.hb_subset_input_set(input, HB_SUBSET_SETS_LAYOUT_FEATURE_TAG);
    hb.hb_set_clear(layoutSet);
    hb.hb_set_invert(layoutSet);

    const nameSet = hb.hb_subset_input_set(input, HB_SUBSET_SETS_NAME_ID);
    hb.hb_set_clear(nameSet);
    hb.hb_set_invert(nameSet);

    const unicodeSet = hb.hb_subset_input_unicode_set(input);
    for (const ch of charsText) {
      hb.hb_set_add(unicodeSet, ch.codePointAt(0));
    }

    subsetFace = hb.hb_subset_or_fail(face, input);
    if (!subsetFace) {
      throw new Error('字体子集化失败（hb_subset_or_fail 返回空）');
    }

    outBlob = hb.hb_face_reference_blob(subsetFace);
    const outLen = hb.hb_blob_get_length(outBlob);
    const outPtr = hb.hb_blob_get_data(outBlob, 0);
    return new Uint8Array(hb.memory.buffer, outPtr, outLen).slice();
  } finally {
    if (outBlob) hb.hb_blob_destroy(outBlob);
    if (subsetFace) hb.hb_face_destroy(subsetFace);
    if (input) hb.hb_subset_input_destroy(input);
    if (face) hb.hb_face_destroy(face);
    if (blob) hb.hb_blob_destroy(blob);
    hb.free(ptr);
  }
}
