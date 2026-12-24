# plate-ocr — 브라우저에서 돌아가는 한국 번호판 OCR

[![License: MIT](https://img.shields.io/badge/code-MIT-blue.svg)](./LICENSE)
[![Models: Apache-2.0](https://img.shields.io/badge/models-Apache--2.0-green.svg)](./THIRD_PARTY_NOTICES.md)
[![Runtime: onnxruntime-web](https://img.shields.io/badge/runtime-onnxruntime--web%20WASM-orange.svg)](./THIRD_PARTY_NOTICES.md)

**라이브 데모: https://poeticecho.github.io/plate-ocr/**

PaddleOCR **PP-OCRv5 Korean ONNX** 모델(`PP-OCRv5_mobile_det` + `korean_PP-OCRv5_mobile_rec`)을
**ONNX Runtime Web(WASM/SIMD)** 으로 브라우저 안에서만 실행하는 독립 ES 모듈과 데모 웹앱입니다.

- 카메라·업로드·드래그앤드롭·클립보드·샘플 이미지로 번호판 인식
- **모든 추론은 기기 안에서 실행** — 사진·영상·인식 결과가 외부 서버로 전송되지 않습니다
- 한국 번호판 형식 판별(신형 3자리 / 구형 2자리 / 지역명 / 특수·영업) + 오인식 문자 보정
- 범용 OCR 결과 확인용 **전체 텍스트 모드**, 바운딩 박스·신뢰도·추론 시간(ms)·히스토리(복사/CSV) 제공
- 모델 파일은 Hugging Face에서 내려받아 **Cache API**에 저장 → 재방문 시 즉시 로딩

---

## 빠른 사용법

```js
import { createPlateOCR } from './plate-ocr.js';

const ocr = createPlateOCR({
  // 모델 다운로드/초기화 진행률 (0~1)
  onProgress: (p) => console.log(p.stage, Math.round((p.overall ?? 0) * 100) + '%', p.text),
});

await ocr.ready; // 모델 준비 완료

// File/Blob, <img>, <canvas>, <video>, ImageBitmap, ImageData 모두 입력 가능
const result = await ocr.recognize(fileOrImageOrCanvas);

console.log(result.plates);   // 번호판 후보 (점수순)
console.log(result.texts);    // 감지된 모든 텍스트 박스
console.log(result.timings);  // { preprocessMs, detectMs, recMs, totalMs, ... }

ocr.dispose();
```

### 결과 객체

```jsonc
{
  "width": 1280, "height": 720,
  "detSize": { "width": 960, "height": 544 },
  "plates": [
    {
      "plate": "123가4567",
      "format": "new",               // "new" | "old" | "region" | "special"
      "formatLabel": "신형 3자리",
      "corrected": false,            // 오인식 문자 보정 여부
      "confidence": 0.949,           // 문자 인식 신뢰도 평균 (0~1)
      "detScore": 0.993,             // 검출 박스 평균 확률
      "score": 0.943,                // 종합 점수 (랭킹용)
      "raw": "123가 4567",           // 인식 원문
      "boxIndices": [0],             // result.texts 인덱스
      "bbox": { "x": 385, "y": 396, "w": 507, "h": 108 }
    }
  ],
  "texts": [
    {
      "text": "123가 4567", "confidence": 0.949, "detScore": 0.993,
      "box": [[386,396],[892,396],[892,504],[386,504]], // TL, TR, BR, BL (px)
      "bbox": { "x": 386, "y": 396, "w": 506, "h": 108 },
      "line": 0
    }
  ],
  "bestText": "123가4567",
  "timings": {
    "preprocessMs": 19.5, "detectMs": 348.1, "postprocessMs": 23.2,
    "recPreprocessMs": 25.0, "recRecognizeMs": 101.9, "recMs": 126.9,
    "totalMs": 517.7, "clientMs": 17.3, "totalWithClientMs": 535.0
  }
}
```

### 다른 프로젝트에 붙이기

이 저장소의 아래 파일만 복사하면 됩니다 (빌드 도구 불필요, 의존성 번들 없음).

```
plate-ocr.js          독립 ES 모듈 (엔진 + 번호판 후처리 + 워커 클라이언트)
plate-ocr.worker.js   module Web Worker (UI 스레드에서 추론 분리)
vendor/ort/           onnxruntime-web 1.31.1 (WASM 번들, MIT)
```

모델은 기본값으로 Hugging Face에서 내려받습니다. 직접 호스팅하려면:

```js
createPlateOCR({
  modelBaseUrl: 'https://my.example.com/plate-ocr-models/', // det.onnx, rec.onnx, dict.txt
  // 또는 개별 URL
  // models: { det: '/models/det.onnx', rec: '/models/rec.onnx', dict: '/models/dict.txt' },
});
```

vendored ORT 대신 jsDelivr의 onnxruntime-web을 쓰려면:

```js
createPlateOCR({
  ortModuleUrl: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.wasm.bundle.min.mjs',
  wasmPaths: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/',
});
```

### 주요 옵션 (`createPlateOCR` / `PlateOCREngine`)

| 옵션 | 기본값 | 설명 |
|---|---|---|
| `onProgress` | – | 진행률/상태 콜백 `{ stage, file, loaded, total, cached, overall, text }` |
| `inline` | `false` | `true`면 Worker 대신 메인 스레드에서 직접 실행 |
| `workerUrl` | `./plate-ocr.worker.js` | 워커 스크립트 URL |
| `ortModuleUrl` | `./vendor/ort/ort.wasm.bundle.min.mjs` | onnxruntime-web ESM 번들 URL |
| `wasmPaths` | `./vendor/ort/` | ORT `.mjs`/`.wasm` 파일 디렉터리 URL |
| `modelBaseUrl` / `models` | Hugging Face URL | 모델 파일 위치 재정의 |
| `useCache` | `true` | Cache API(`plate-ocr-models-v1`) 캐싱 |
| `executionProviders` | `['wasm']` | ORT 실행 프로바이더 |
| `numThreads` | `0` (자동) | `0`: `crossOriginIsolated`일 때만 멀티스레드, 아니면 1 |
| `maxSide` | `1600` | `recognize()` 전 입력 이미지 최대 변 길이(px) |
| `detLimit` | `960` | 검출 모델 입력 최대 변 길이 |
| `detThresh` / `boxThresh` | `0.3` / `0.6` | DB 확률맵 이진화 임계값 / 박스 평균 점수 컷 |
| `unclipRatio` | `1.5` | DB unclip 확장 비율 |
| `minBoxSize` | `3` | 검출 박스 최소 짧은 변 (검출 좌표계 px) |
| `recMaxWidth` | `1280` | 인식 크롭 최대 가로 길이 (높이는 48 고정) |

### 저수준 API / 유틸 내보내기

```js
import {
  PlateOCREngine,        // Worker 없이 직접 실행할 엔진 클래스
  sourceToImageData,     // File/Blob/엘리먼트 → RGBA 픽셀(최대 변 maxSide로 축소)
  cleanOcrText,          // OCR 원문 정규화 (NFKC/NFC, 공백·구분기호 제거)
  decodePlateText,       // 문자열 → { plate, format, corrected } | null
  findPlates,            // texts[] → 번호판 후보 목록
  buildChars,            // dict.txt → 클래스 테이블
  decodeCTC,             // CTC greedy 디코드 (테스트용)
  DEFAULT_MODELS,        // 기본 모델 URL/크기/캐시 이름
  PlateOCRError,         // { code, message, detail }
} from './plate-ocr.js';
```

`sourceToImageData`는 메인 스레드(DOM)에서만 동작하며, Worker 안에서는 엔진이 RGBA 데이터를 직접 받습니다.

---

## 모델 및 텐서 스펙

출처: Hugging Face [`Rheechan/paddleocr-v5-korean-onnx`](https://huggingface.co/Rheechan/paddleocr-v5-korean-onnx) (Apache-2.0, PaddleOCR 원본 모델의 ONNX 미러)

| 파일 | 크기(바이트) | 입력 텐서 | 출력 텐서 | 비고 |
|---|---:|---|---|---|
| `det.onnx` | 4,826,518 | `x` float32 `[N, 3, H, W]` (H·W 동적) | `fetch_name_0` float32 `[N, 1, H, W]` | `PP-OCRv5_mobile_det` (DB 검출). 출력은 이미 **0~1 확률맵**(sigmoid 포함) |
| `rec.onnx` | 13,401,252 | `x` float32 `[N, 3, 48, W]` (W 동적) | `fetch_name_0` float32 `[N, T, 11947]` | `korean_PP-OCRv5_mobile_rec`. 로짓(softmax 전) |
| `dict.txt` | 47,451 | – | – | 11,945자 (한글 자모·음절 + 숫자/영문/기호). 11946행의 빈 줄 제외 |

**전처리 규칙 (실측 검증 완료)**

- `det.onnx`: RGB 채널, 최대 변이 960을 넘으면 비율 축소 후 가로·세로를 32의 배수로 맞춤,
  정규화 `(pixel/255 - mean) / std`, `mean = [0.485, 0.456, 0.406]`, `std = [0.229, 0.224, 0.225]`, CHW 레이아웃.
- `rec.onnx`: 크롭을 높이 48px로 원근 보정 리샘플(가로는 비율 유지), RGB, 정규화 `(pixel/255 - 0.5) / 0.5`, CHW.
- **CTC 클래스**: `0` = blank, `1..11945` = `dict.txt` 각 줄, `11946` = 공백(`use_space_char`). 총 11,947 클래스.

---

## 처리 파이프라인

1. **입력 변환** — `File/Blob`·`<img>`·`<video>`·`<canvas>` 등을 최대 변 `maxSide`(기본 1600px) 이하 RGBA로 변환
   (EXIF 회전은 `createImageBitmap(..., { imageOrientation: 'from-image' })`로 반영).
2. **검출 전처리** — 위 규칙으로 `[1, 3, nh, nw]` Float32 텐서 생성 → `det.onnx` 실행.
3. **검출 후처리(DB)** —
   - 확률맵 `> 0.3` 이진화 → 8-연결 성분 추출
   - 성분 평균 확률 `< 0.6` 제외, 픽셀 4개 미만 제외
   - PCA(공분산 주축)로 기울어진 최소 사각형 적합
   - unclip 확장 `d = area × 1.5 / perimeter`, 짧은 변 `< 3` 제외
   - 원본 좌표계로 역변환 → 읽기 순서(위→아래, 같은 줄은 왼→오) 정렬 및 `line` 부여
4. **인식** — 각 박스 quad를 원근 변환(호모그래피)으로 48px 높이 텐서로 샘플링 → `rec.onnx` 실행 → CTC greedy decode
   (빈 문자열·기호만 있는 잡음 박스 제외).
5. **번호판 판별** — 공백/구분기호·전각문자·자모를 정규화한 뒤 아래 레이아웃과 매칭:

| 형식 | 정규식 | 예 |
|---|---|---|
| 신형 3자리 (`new`) | `^\d{3}[가-힣]\d{4}$` | `123가4567` |
| 구형 2자리 (`old`) | `^\d{2}[가-힣]\d{4}$` | `45나6789` |
| 지역명 (`region`) | `^(서울\|부산\|대구\|인천\|광주\|대전\|울산\|세종\|경기\|강원\|충북\|충남\|전북\|전남\|경북\|경남\|제주)\d{2}[가-힣]\d{4}$` | `서울31가1234` |
| 특수·영업 (`special`) | `^(외교\|영업\|헌법\|임시\|건설\|경찰\|소방\|국회\|법원\|검찰\|육군\|해군\|공군\|의전\|행정\|협약\|방첩\|기동)\d{2}[가-힣]\d{4}$` | `영업12가3456` |

   - 직접 매칭 실패 시에만 **숫자 자리 오인식 보정**: `O/o/D/Q→0`, `I/l/i/L/|/!→1`, `Z/z→2`, `S/s→5`, `B→8`,
     `G/b→6`, `T/t→7`, `A→4`, `g/q→9` (보정 시 `corrected: true`, 점수 ×0.88)
   - 개별 박스, 같은 줄 박스 결합(예: `서울` + `31가 1234` → `서울31가1234`), 전체 읽기순 결합을 모두 시도
   - 점수 = 신뢰도 × 검출점수 × 형식 가중치(신형/지역 1.0, 구형 0.97, 특수 0.92), 번호판 문자열 기준 중복 제거
   - 지역명 등 여러 박스 결합이 단일 박스의 짧은 해석(예: `서울31가1234` 속 `31가1234`)을 덮으면 후자를 감점

---

## 데모 앱 (`index.html`)

| 기능 | 설명 |
|---|---|
| **샘플 4종** | 합성 번호판 장면(신형 `123가4567`, 구형 `45나6789`, 지역명 `서울31가1234`, 기울기 `678다9012`) |
| **사진 선택 / 드래그앤드롭 / 붙여넣기** | 파일 선택, 화면 아무 곳에나 드래그, `Ctrl+V`(모바일은 길게 눌러 붙여넣기) |
| **실시간 카메라 스캔** | `facingMode: environment`, 시작/정지, 프레임 캡처→추론→오버레이 반복(약 0.4~0.9초 간격), 동일 번호판은 히스토리에 중복 저장하지 않음 |
| **번호판 / 전체 텍스트 모드** | 결과 목록과 오버레이 라벨을 번호판 일치 항목 중심 ↔ 모든 감지 텍스트로 전환 |
| **오버레이** | 검출 박스(파랑), 번호판 일치 박스·영역(초록) + 신뢰도(%) 라벨 |
| **결과 카드** | 번호판(큰 글자)·형식 배지·신뢰도 바·검출/인식/전체 ms·오인식 보정 안내·다른 후보 |
| **히스토리** | 시간·출처·신뢰도 기록, 행별 복사, 전체 복사, **CSV 내보내기**(UTF-8 BOM), 지우기 |
| **모델 로딩 UI** | 진행률 바 + 파일별 MB + 단계 표시, 실패 시 원인 안내와 **다시 시도** 버튼 |

모바일 세로 화면(390×844)에서 페이지 스크롤 없이 한 화면에 들어오도록 설계했고, 데스크톱에서는 2단 레이아웃으로 확장됩니다.

### 샘플 이미지

`samples/*.png`는 데모용으로 **프로그램으로 합성한 장면**(실제 번호판·차량 사진이 아님)입니다.

---

## 캐싱 · 보안 · 개인정보

- 최초 방문 시 `det.onnx`(4.6MB) + `rec.onnx`(12.8MB) + `dict.txt`(46KB) ≈ **18.3MB**를 Hugging Face에서 내려받아
  브라우저 **Cache Storage**(`plate-ocr-models-v1`)에 저장합니다. 재방문 시 네트워크 없이 캐시에서 즉시 로드합니다.
- 외부로 나가는 요청은 모델/사전 다운로드뿐이며, **이미지·영상·인식 결과는 어디에도 전송되지 않습니다**
  (히스토리는 페이지 메모리에만 유지, 새로고침 시 초기화).
- 카메라·클립보드는 브라우저 권한이 필요하고, 카메라는 **HTTPS(localhost 포함)** 에서만 동작합니다.
- 사내망 등에서 Hugging Face가 차단되면 로딩 오버레이에 원인과 재시도 버튼이 표시됩니다.
  이때 모델을 직접 호스팅해 `modelBaseUrl`로 지정하면 됩니다.

## GitHub Pages와 WASM 스레드(COOP/COEP)

GitHub Pages는 `Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` 헤더를 설정할 수 없어
`SharedArrayBuffer`가 없습니다. 그래서 모듈은 `crossOriginIsolated` 여부를 감지해:

- **GitHub Pages(비격리)**: `ort.env.wasm.numThreads = 1` (단일 스레드 WASM + SIMD)
- **COOP/COEP를 붙인 호스팅(격리)**: `numThreads = min(4, hardwareConcurrency)` 자동 적용

직접 호스팅하면서 멀티스레드를 쓰려면 응답에 아래 헤더를 추가하세요.

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

(모델을 다른 오리진에서 받는 경우 CORS(`Access-Control-Allow-Origin`)가 허용되어야 합니다. Hugging Face CDN은 `*`를 반환합니다.)

---

## 테스트

```bash
node test/plate-match.test.mjs   # 번호판 정규화/매칭·CTC 단위 테스트 (의존성 없음)
```

브라우저 실검증(headless Chromium, 로컬 정적 서버 + 실제 Hugging Face 모델 다운로드):

| 샘플 | 기대 | 인식 결과 | 형식 | 신뢰도 | 검출* | 인식 | 전체 |
|---|---|---|---|---|---|---:|---:|---:|
| `sample-1-new.png` | `123가4567` | `123가 4567` → **123가4567** | 신형 3자리 | 94.9% | 368ms | 127ms | 535ms |
| `sample-2-old.png` | `45나6789` | `45나 6789` → **45나6789** | 구형 2자리 | 94.4% | 319ms | 101ms | 439ms |
| `sample-3-region.png` | `서울31가1234` | `서울` + `31가 1234` → **서울31가1234** | 지역명 | 98.8% | 303ms | 127ms | 451ms |
| `sample-4-tilt.png` (8° 기울기) | `678다9012` | `678다 9012` → **678다9012** | 신형 3자리 | 94.1% | 322ms | 110ms | 459ms |

\* 검출 = 검출 전처리 + det.onnx 추론(1스레드 WASM SIMD), 전체 = 클라이언트 이미지 변환 포함. 브라우저·기기에 따라 달라집니다.

추가로 확인한 항목:

- 콘솔 오류·페이지 오류·실패 요청 **0건** (데스크톱 1280×800, 모바일 390×844)
- 실시간 카메라 루프: 가상 카메라 피드로 스캔 → `123가4567` 반복 인식, 중복 히스토리 방지, 정지 시 마지막 프레임 유지
- 모델 최초 로딩 진행률(파일별 MB/%) · 재방문 캐시 로드 **0.7초** · 네트워크 차단 시 안내 + 재시도 성공
- COOP/COEP 헤더 환경에서 `crossOriginIsolated: true`, 스레드 자동 4개 동작
- `inline: true`(Worker 없는 메인 스레드 실행) 동작
- CSV 내보내기(UTF-8 BOM, 한글 정상), 업로드·드래그앤드롭·클립보드 경로

---

## 한계 및 주의사항

- **합성 이미지 기준 검증**입니다. 실제 도로 사진은 빛 반사·그늘·야간 조명·비·흔들림·원거리에서 정확도가 낮아질 수 있습니다.
  번호판 글자 높이가 화면에서 대략 **20px 이상**(번호판 전체 폭 250px 이상)일 때 안정적으로 읽힙니다.
- 번호판 형식은 위 4가지 레이아웃과 17개 지역명·18개 특수 접두만 판별합니다. 그 외 특수 번호판(외교 세부 형식,
  임시·기관 번호 등)은 `전체 텍스트` 모드에서 원문만 확인할 수 있습니다.
- 오인식 문자 보정은 직접 매칭이 실패했을 때만 숫자 자리에 적용되며, 보정된 결과는 `corrected: true`로 표시됩니다.
- 추론은 WASM(SIMD) 단일 실행 경로만 검증했습니다. `executionProviders` 옵션으로 다른 ORT EP를 지정할 수는 있지만
  이 저장소에 포함된 번들(`ort.wasm.bundle.min.mjs`)은 WASM 전용이며, 다른 EP(WebGL 등)는 동적 shape 모델에서의 동작을 보장하지 않습니다.
- 프레임당 추론 시간은 검증 환경에서 약 0.4~0.5초(1스레드)이며, 저사양 모바일에서는 더 길어집니다(카메라 루프는 이전 추론이 끝난 뒤 다음 프레임 처리).
- 입력 이미지는 기본 최대 변 1600px로 축소해 처리합니다. 아주 큰 사진(수천 px)의 초소형 번호판은 식별력이 떨어질 수 있습니다.
- 히스토리·CSV는 현재 열린 페이지 메모리 기준이며 서버 저장은 없습니다(새로고침 시 초기화).
- iOS Safari는 메모리 제약이 커서 매우 큰 이미지·고해상도 카메라에서 `maxSide`를 더 낮춰 쓰는 것을 권장합니다.
- 클립보드 읽기 버튼(`navigator.clipboard.read`)은 브라우저·권한에 따라 막힐 수 있으며, 이때 `Ctrl+V` 붙여넣기는 그대로 동작합니다.

---

## 라이선스 및 출처

- **이 저장소의 코드**(`plate-ocr.js`, `plate-ocr.worker.js`, `app.js`, `index.html`, `styles.css`, 테스트): **MIT** ([LICENSE](./LICENSE))
- **모델** (`det.onnx`, `rec.onnx`, `dict.txt`): **Apache-2.0** — PaddleOCR © PaddlePaddle Authors
  - https://github.com/PaddlePaddle/PaddleOCR
  - Hugging Face 미러: https://huggingface.co/Rheechan/paddleocr-v5-korean-onnx
    (`det.onnx` ← `PaddlePaddle/PP-OCRv5_mobile_det_onnx`, `rec.onnx` ← `monkt/paddleocr-onnx` `languages/korean`)
- **ONNX Runtime Web** 1.31.1 (`vendor/ort/*`): **MIT** © Microsoft Corporation — https://github.com/microsoft/onnxruntime
- 자세한 내용은 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) 참고
