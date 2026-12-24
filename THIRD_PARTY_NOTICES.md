# Third-Party Notices

이 프로젝트는 아래 제3자 소프트웨어와 모델을 사용합니다. 각 구성 요소는 원 저작자의 라이선스를 따릅니다.

## 1. PaddleOCR PP-OCRv5 모델 (`det.onnx`, `rec.onnx`, `dict.txt`)

- **라이선스**: Apache License 2.0 — https://www.apache.org/licenses/LICENSE-2.0
- **저작권**: Copyright © PaddlePaddle Authors
- **원본 프로젝트**: https://github.com/PaddlePaddle/PaddleOCR
- **ONNX 미러**: https://huggingface.co/Rheechan/paddleocr-v5-korean-onnx
  - `det.onnx` ← `PaddlePaddle/PP-OCRv5_mobile_det_onnx` (`inference.onnx`)
  - `rec.onnx` ← `monkt/paddleocr-onnx` `languages/korean/rec.onnx` (`korean_PP-OCRv5_mobile_rec`)
  - `dict.txt` ← `monkt/paddleocr-onnx` `languages/korean/dict.txt`
- 모델 파일은 저장소에 포함하지 않고 배포 시 Hugging Face에서 내려받습니다.

## 2. ONNX Runtime Web v1.31.1 (`vendor/ort/`)

- **라이선스**: MIT License
- **저작권**: Copyright (c) Microsoft Corporation. All rights reserved.
- **저장소**: https://github.com/microsoft/onnxruntime
- **포함 파일**
  - `ort.wasm.bundle.min.mjs` — onnxruntime-web WASM 번들 (ESM)
  - `ort-wasm-simd-threaded.mjs` — WASM 로더 글루
  - `ort-wasm-simd-threaded.wasm` — ONNX Runtime WASM SIMD 런타임
- 원본 배포: https://www.npmjs.com/package/onnxruntime-web/v/1.31.1

## 3. 테스트용 합성 샘플 이미지 (`samples/*.png`)

- 이 저장소에서 데모 목적으로 프로그래밍 생성한 합성 장면입니다. 실제 차량·번호판 사진이 아니며 개인정보를 포함하지 않습니다.
- 렌더링에 사용한 글꼴은 저장소에 포함되지 않습니다(생성 환경의 로컬 글꼴 사용).
