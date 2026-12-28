# Chamonix Ski

실제 몽블랑 산군 고도 데이터(DEM) 위를 1인칭으로 활강하는 브라우저 스키 게임입니다.
Three.js, TypeScript, Vite로 만들었습니다.

**[지금 플레이하기](https://ssanghyeon005-cyber.github.io/mont-blanc-ski/)** (폰과 컴퓨터, 설치와 로그인 없음)

![몽블랑 스키](public/preview.jpg)

## 실행

Node.js 20.19 이상이 필요합니다.

```bash
npm install
npm run dev       # 개발 서버
npm run build     # 타입 검사 후 dist/ 생성
npm run preview   # 빌드 결과 확인
npm test          # 단위 테스트
```

`dist/`는 정적 파일이라 어떤 웹 서버에든 그대로 올릴 수 있습니다. 파일을 더블클릭해 `file://`로 열면
브라우저가 모듈과 지형 타일을 막으므로 동작하지 않습니다.

## 조작

| 키 | 동작 |
| --- | --- |
| `A` / `D` | 엣지, 카빙 |
| `W` / `F` | 폴링(평지에서 약 20~25 km/h, 오르막은 천천히), 속도가 붙으면 턱 자세 |
| `Q` / `E` | 왼쪽/오른쪽 폴 |
| `S` | 파우더에서 뜨기 |
| `Shift` | 하키 스톱 |
| `Space` | 눌러서 모으고 떼면 점프 |
| `1`–`6` | 출발 지점 |

터치 화면에서는 왼쪽을 끌어 조작하고 오른쪽을 끌어 둘러봅니다. 시작 화면에서 GYRO를 켜면 폰을 기울여 조작합니다.
게임패드도 지원합니다.

## 배포

`npm run build`로 만든 `dist/`를 `gh-pages` 브랜치에 올리면 GitHub Pages 주소에 반영됩니다.

## 구조

```
src/
  terrain/   DEM 로딩, 높이 굽기(워커), LOD 쿼드트리, 물리용 높이 샘플러
  shaders/   지형, 하늘, 그림자 GLSL
  snow/      스키 자국, 눈보라 입자, 눈덩이
  skier/     물리, 장비 모델, 카메라
  render/    조명, 품질 단계, HDR 후처리
  input/ ui/ audio/ core/
  game.ts    전체 연결과 프레임 루프
public/dem/  지형 타일 (npm run fetch-dem 으로 다시 받기)
```

### 물리와 소리

- 폴링은 다리 힘(체중 1kg당 6.5W)으로 제한되어 가파를수록 느려지고, 약 30도부터는 오르지 못하고 돌아 내려옵니다.
- 회전 속도는 버틸 수 있는 횡가속도로 제한되어, 빠를수록 큰 호를 그립니다.
- 바람, 눈 긁는 소리, 착지음은 `audio/engine.ts`가 실시간으로 합성합니다. 음원 파일은 없습니다.

### 눈과 언덕이 그려지는 방식

- **언덕**: DEM(1m 단위로 반올림된 값)을 3차 B-스플라인으로 다시 샘플링해 계단 현상을 없앱니다. 메시는 발밑 7cm에서
  먼 산 수백 m까지 거리에 따라 연속적으로 바뀝니다.
- **눈**: 바람 자국과 눈 더미는 실제 형상으로 솟아 있고, 알갱이·미세 그림자·눈 속 산란광은 셰이더가 더합니다.
- **풍식 자국(사스트루기)**: 바람 맞는 곳만 날카로운 턱과 움푹한 골로 깎이고, 바람을 피한 곳은 매끈합니다.
  발레 블랑슈 실제 사진을 기준으로 맞췄습니다.
- **스키 자국**: 매 프레임 깊이 맵에 그려 지형을 실제로 파냅니다.
- **바위**: 세 방향에서 투영한 무늬를 써서 절벽에서도 늘어나지 않습니다.

`terrain/detailLayers.ts`의 `layerWeights`, `rockRelief`는 `shaders/detail.glsl`과 짝을 이룹니다.
한쪽만 고치면 스키가 눈에 묻히거나 떠 보이니 함께 수정하세요.

## 데이터 출처

고도: [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen Terrarium).
