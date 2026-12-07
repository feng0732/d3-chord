# 窄带弦端点角度收拢诊断报告

范围：`d3-chord` 3.0.2（本仓库 `src/`，`src/ribbon.js` 与 npm 发布包 `d3-chord@3.0.2/dist/d3-chord.mjs` 中对应代码逐字一致）。
依赖：`d3-path@3.1.1`（`package.json` 声明 `"d3-path": "1 - 3"`，lockfile 锁定 3.1.1）。

---

## 0. 结论摘要

| 问题 | 结论 |
| --- | --- |
| 局部 `padAngle` 在哪里处理 | `ribbon()` 求值时，对 **source 端和 target 端各做一次**，位置在 `src/ribbon.js:59-64`，早于任何绘制调用 |
| 内缩量 | 每侧 `padAngle/2`，所以一端的角宽总共减少 `padAngle`（`W_after = W - padAngle`） |
| 收拢规则 | 若 `\|a1-a0\| <= padAngle + 1e-12`，把两端角度**同时钉到该端弧的中点** `(a0+a1)/2`；否则两端各向内推 `padAngle/2` |
| 哪一端内缩 | 非 directed 的 `chord()` 在 `src/chord.js:87-91` 强制把 `value` 较大的一端设为 `source`，所以**窄端恒为 `target`**；directed 弦两条边角宽相等，窄则两端同时收拢 |
| 两条渲染路径是否一致 | **规则本身一致**（数值只算一次，`context` 只决定后续写入哪里）；**渲染产物不一致**：`d3-path` 的 `arc()` 会静默丢弃 `<= 1e-6` 的微小弧，而 Canvas `arc()` 会照画。于是 `W_after` 落在 `(0, 1e-6]` 的薄带内，字符串路径少一段 `A`，Canvas 路径多一段弧 |
| 区分局部 vs 整体缩放 | 见第 7 节：`[[0,10],[1,0]]` + `ribbon().padAngle(0.6)` 对比 `chord().padAngle(0.6)` |

---

## 1. 代码路径追踪：局部 `padAngle` 是怎么用的

`ribbon()` 每次调用都从头求值 accessor（`src/ribbon.js:44-55`）：

```js
ap = padAngle.apply(this, arguments) / 2,       // 局部 padAngle，立即折半
sr = +sourceRadius.apply(this, (argv[0] = s, argv)),
sa0 = startAngle.apply(this, argv) - halfPi,
sa1 = endAngle.apply(this, argv) - halfPi,
tr = +targetRadius.apply(this, (argv[0] = t, argv)),
ta0 = startAngle.apply(this, argv) - halfPi,
ta1 = endAngle.apply(this, argv) - halfPi;
```

关键点：

1. `padAngle` 在 ribbon 层是**局部量**，只影响本次路径成形，**不写回** `d.source/startAngle` 等数据。
2. 同一份 `ap` 同时作用于 source 和 target，没有按 value 比例分配。
3. `- halfPi` 是纯旋转偏移，对“中点”与“宽度”都没有影响（第 3 节的公式在旋转后的坐标系里计算）。

随后是收拢规则（`src/ribbon.js:59-64`）：

```js
if (ap > epsilon) {                                              // epsilon = 1e-12, src/math.js:8
  if (abs(sa1 - sa0) > ap * 2 + epsilon) sa1 > sa0 ? (sa0 += ap, sa1 -= ap) : (sa0 -= ap, sa1 += ap);
  else sa0 = sa1 = (sa0 + sa1) / 2;
  if (abs(ta1 - ta0) > ap * 2 + epsilon) ta1 > ta0 ? (ta0 += ap, ta1 -= ap) : (ta0 -= ap, ta1 += ap);
  else ta0 = ta1 = (ta0 + ta1) / 2;
}
```

绘制（`src/ribbon.js:66-80`）：

```js
context.moveTo(sr * cos(sa0), sr * sin(sa0));
context.arc(0, 0, sr, sa0, sa1);                                 // source 弧
if (sa0 !== ta0 || sa1 !== ta1) {                                // 是否还要画 target 端
  if (headRadius) { ... }                                        // ribbonArrow 分支
  else {
    context.quadraticCurveTo(0, 0, tr * cos(ta0), tr * sin(ta0));
    context.arc(0, 0, tr, ta0, ta1);                             // target 弧
  }
}
context.quadraticCurveTo(0, 0, sr * cos(sa0), sr * sin(sa0));
context.closePath();
```

注意第 68 行的判断用的是**收拢之后**的 `sa0/sa1/ta0/ta1`。当两端都被钉到同一个点时，target 弧被整体跳过；当仅一端被钉住时，该端的两条二次贝塞尔曲线都会汇聚到同一个点（尖角）。

---

## 2. 收拢规则的精确表述

设某端的原始角宽为 `W = |a1 - a0|`（`a0/a1` 已做 `-π/2` 偏移），局部 `padAngle = p`：

- `p <= 2e-12`：整块 padding 被跳过（`ap > epsilon` 为假），两端都不动。
- `W > p + 1e-12`（保留分支）：`W_after = W - p`，两端各内推 `p/2`，端点始终朝弧心方向移动。
- `W <= p + 1e-12`（收拢分支）：`a0 = a1 = (a0 + a1) / 2`，即**把整段弧替换成它的中点这一个点**。

两个容易踩的细节：

1. 判定阈值里的 `1e-12` 是 `src/math.js` 的 `epsilon`，与 `d3-path` 内部的 `1e-6` **不是同一个常量**。前者只决定 ribbon 是否进入收拢分支，后者决定渲染器是否把一段弧画出来（第 6 节）。
2. 中点取的是**未 padding 的原始端点**的中点（`-π/2` 是公共偏移，不改变中点）。因此 `p` 继续增大时，钉住的位置**完全不动**：这就是“突然收拢”的观感来源——宽度线性减到 0 后，所有更大的 `p` 都共享同一个固定尖点，而同一根弦另一端的弧还在继续同步变窄。

用仓库里的 `[[0,1],[0.02,0]]` 实测（`src` 为 group 0 / value 1，`target` 为 group 1 / value 0.02，`radius=100`）：

| `padAngle` | target `W_after` | target 是否收拢 | string `A` 数 | Canvas `arc()` 调用数 |
| --- | --- | --- | --- | --- |
| 0 | 0.123199712 | 否 | 2 | 2 |
| 0.123198 | 1.7119e-6 | 否 | 2 | 2 |
| 0.123199 | 7.119e-7 | 否（但 `d3-path` 消隐） | **1** | 2 |
| 0.123199711904... | ~1.0e-12 | 边界（浮点相关） | 1 | 2 |
| 0.1232 | 0 | **是** | 1 | 2 |
| 0.15 | 0 | **是** | 1 | 2 |

target 原始角宽在浮点下约为 `0.12319971190548173`，所以名义阈值是 `p ≈ 0.1231997119`（实际边界受 `-(π/2)` 平移的舍入影响，可能有最后几位 ulp 的抖动，见 6.3）。

---

## 3. 哪一端发生了角内缩

### 3.1 非 directed（`chord()` / `chordTranspose()`）

`src/chord.js:87-91`：

```js
if (chord.source && chord.target && chord.source.value < chord.target.value) {
  const source = chord.source;
  chord.source = chord.target;
  chord.target = source;
}
```

角宽与 value 成正比（同一个 `k`），因此 **`target` 恒为 value 较小、角宽较窄的一端**。用 `[[0,1],[0.02,0]]` 验证：

```
source: index=0, value=1,    W=6.159985595
target: index=1, value=0.02, W=0.123199712   ← 窄端，p>=0.1232 时被钉在中点
```

`chordTranspose()` 用的是同一套 swap 逻辑，结论不变（实测 `[[0,10],[1,0]]` 转置后仍是 target 端宽 0.571199）。

### 3.2 directed（`chordDirected()`）

同一条边的 source/target 角宽都等于 `matrix[i][j] * k`，**两端等宽**。实测 `[[0,1],[0.02,0]]`：

```
chord: src.idx=1 value=0.02 W=0.0616 | tgt.idx=0 value=0.02 W=0.0616
```

因此 directed 弦一旦窄到被 `p` 覆盖，**两端同时收拢**，没有“只有 source 或只有 target”之分。

### 3.3 self-chord（`source === target` 同一对象）

`chord()` 在 `i === j` 时执行 `chord.source = chord.target`（`src/chord.js:85`）。此时 `sa0===ta0 && sa1===ta1`，`src/ribbon.js:68` 分支被跳过，target 弧不画，只剩 source 弧 + 一条回到起点的二次曲线，属于正常闭合，不存在错侧收拢。

**结论：报告口径里的“角内缩”端 = 非 directed 弦的 `target` 端（value 较小侧）。** 复现矩阵若写成 `[[0,1],[0.02,0]]`，内缩发生在一组 1（group 1、value 0.02）的 target 端；若想让它发生在 source 命名下，可以把矩阵转置为 `[[0,0.02],[1,0]]`，但 `chord()` 仍会再交换回来，最终内缩的仍是 `target`（group 0）。

---

## 4. 三个视觉症状的成因映射

| 症状 | 触发条件 | 机制 |
| --- | --- | --- |
| **尖角 / 突然收拢** | 一端 `W <= p+1e-12`，另一端正常 | 该端的 target 弧被整段替换为中点，两条从 `(0,0)` 出发的二次曲线都终止于同一个点，形成 cusp；且此后 `p` 增大不再改变该点位置 |
| **重叠 / 打结** | 两端都 `W <= p+1e-12`，且两中点角相距较大 | 两根弦的端点都被钉到各自中点，多边形退化成“从一个点连到对角另一个点再回来”；两条边界曲线会在中途交叉 |
| **整条弦异常纤细** | 用户把 `chord.padAngle` 和 `ribbon.padAngle` 设成同一数值 | chord 层先按 `k` 全局缩放（`src/chord.js:52-53`），ribbon 层再按绝对值二次裁剪，窄端被扣两次，更容易落进收拢分支 |

“重叠”的最小复现（两端都窄且中点相隔约 π）：

```js
import {chord, ribbon} from "d3-chord";

const m = [[0, 0.01, 100], [0.01, 0, 0], [100, 0, 0]];
const c = chord()(m).find(d => d.source.index === 0 && d.target.index === 1);
console.log(ribbon().radius(100).padAngle(0.15)(c));
```

实测两端角宽都是 `0.000314`，两个中点分别落在 `-π/2` 和 `+π/2` 附近，输出为：

```
M0.015706392564118425,-99.99999876654616
Q0,0,-0.015706392564106178,99.99999876654616
Q0,0,0.015706392564118425,-99.99999876654616Z
```

对还原后的多边形做边-边求交扫描（采样两段二次曲线，排除相邻边），该形状有 **2 个自交点**（蝴蝶结形）；只收拢一端时自交点为 0，但端点处切线突变，即“尖角”。所以“重叠”与“尖角”可用自交数区分：`W` 双端 < p → 2 处自交；单端 < p → 0 处自交但出现 cusp。

> 注意 `ribbon.padAngle` 不做 `>= 0` 钳制（`chord.padAngle` 做了 `max(0, _)`，`src/chord.js:106`）。负的局部 `padAngle` 反而会把端弧**加宽**，同样会产生与相邻弦的重叠，只是原因相反。

---

## 5. 两条渲染路径的公共部分

`src/ribbon.js:57` 只在没有外部 context 时才创建 `d3-path` 的 `Path`：

```js
if (!context) context = buffer = path();
```

之后所有 `moveTo/quadraticCurveTo/closePath/arc` 都发到同一个 `context`。因此：

- 角度裁剪、收拢、`sr/tr` 半径、`cos/sin` 端点坐标，**两条路径拿到的是完全相同的数值**；
- 唯一的差异来自 `arc()` 的实现：`d3-path` 要序列化成 SVG 字符串，Canvas 直接执行原生命令。

---

## 6. 两条渲染路径的逐项对照

### 6.1 一致的部分

| 项目 | 字符串路径（`d3-path` 3.1.1） | Canvas context | 是否一致 |
| --- | --- | --- | --- |
| 角度收拢规则 | 在 `ribbon.js:59-64` 计算一次 | 同一个变量 | ✅ 数值一致 |
| 起点 `moveTo` | `M` | `moveTo` | ✅ |
| source 弧 | `A(r,r,…)` | `arc(0,0,r,a0,a1)` | ✅ 端点/扫角一致 |
| 边界曲线 | `Q0,0,x,y` | `quadraticCurveTo(0,0,x,y)` | ✅ 控制点都是原点 |
| `closePath` | `Z` | `closePath` | ✅ |
| 完全收拢（`W_after=0`） | target `arc()` 因 `da=0` 不输出 `A` | `arc(a,a)` 是零扫角，按规范不画弧 | ✅ 几何一致（见 6.3 的指令流差异） |
| 下降角（startAngle > endAngle） | `d3-path` 把 `da<0` 归一化为 `da+2π`，画长弧 | Canvas `anticlockwise=false` 同样按角度递增方向画长弧 | ✅ 都画“长的那边” |

### 6.2 不一致的部分：`d3-path` 的 `1e-6` 弧消隐

`d3-path@3.1.1` 在 `dist/d3-path.mjs` 里：

```js
epsilon = 1e-6, tauEpsilon = tau - epsilon;   // line 4-5
...
arc(x, y, r, a0, a1, ccw) {                    // line 118
  ...
  if (da > tauEpsilon) { ... }                 // 整圆特判：输出两段 A
  else if (da > epsilon) {                     // line 153：扫角 <= 1e-6 直接不画
    ...
    this._append`A...`;
  }
}
```

而 Canvas 的 `arc()` 只要起止角不同就会画（无 `1e-6` 阈值），且会先把当前点 `lineTo` 到弧起点。二者的阈值差是 6 个数量级：

- ribbon 判定“保留”的门槛：`W_after > 1e-12`
- `d3-path` 判定“画出来”的门槛：`W_after > 1e-6`

于是存在一个薄带 `W_after ∈ (1e-12, 1e-6]`：**ribbon 认为弧还在，Canvas 也真的画了，但字符串路径把它丢掉了。** 这就是两条渲染路径在代码逻辑上唯一的实质分歧。

以 `[[0,1],[0.02,0]]`、`radius=100`、`p=0.123199`（`W_after=7.119e-7`）为例：

```
string: M6.156055085632332,-99.8103350649754
        A100,100,0,1,1,-18.374916792459,-98.29731650899839       ← source 弧
        Q0,0,-6.156126141155556,-99.81033068242076                ← 第一条边界
        Q0,0,6.156055085632332,-99.8103350649754                  ← target 弧被丢弃，直接从 ta0 接到 source 起点
        Z

Canvas: M(6.156055085632,-99.810335064975)
        arc(0,0,100,-1.509196826795,4.527589768479)               ← source 弧
        Q(0,0,-6.156126141156,-99.810330682421)
        arc(0,0,100,4.650788768479,4.650789480385)                ← target 的 7.1e-7 弧仍然被画出
        Q(0,0,6.156055085632,-99.810335064975)
        Z
```

该薄带的几何偏差最大约 `1e-6 rad × r`（`r=100` 时约 `1e-4 px`），肉眼不可见；但**指令流不同**：

- 字符串：target 端顶点落在 `ta0`（内推后的起点），target 弧段不存在；
- Canvas：target 端是一段 `[ta0, ta1]` 的真实弧。

因此任何“把 Canvas 调用序列和 SVG 字符串逐指令比对”的测试/快照，在这个薄带内必然失败；反之，只比较最终几何的点集则看不出差异。

### 6.3 完全收拢时的一致性

当 `W_after = 0`（如 `p=0.15`），两条路径的几何一致，但**指令流仍不同**：

```
string: M7.492970727274235,-99.71888181122075
        A100,100,0,1,1,-19.69046076089605,-98.04226514633173
        Q0,0,-6.156090613394373,-99.8103328737044
        Q0,0,7.492970727274235,-99.71888181122075
        Z                                                        ← 只有 1 个 A、2 个 Q

Canvas: M(7.492971,-99.718882)
        arc(r=100, a0=-1.495796327, a1=4.514189268)
        Q(0,0)->(-6.156091,-99.810333)
        arc(r=100, a0=4.650789124, a1=4.650789124)               ← 仍收到一次零扫角 arc 调用
        Q(0,0)->(7.492971,-99.718882)
        Z
```

Canvas 侧的 `arc(a,a)` 按 Canvas 规范是空操作（当前点已等于弧起点，不会产生额外的 `lineTo`），所以渲染结果相同；但 `context.arc` 调用次数并没有减少。`d3-path` 侧的 `arc()` 在 `da=0` 时同样不输出 `A`。**结论：最终形状一致，指令流不一致。**

### 6.4 `ribbonArrow` 分支

`src/ribbon.js:69-73` 在 `headRadius` 存在时用 `lineTo` 代替 target 弧：

```js
var hr = +headRadius.apply(this, arguments), tr2 = tr - hr, ta2 = (ta0 + ta1) / 2;
context.quadraticCurveTo(0, 0, tr2 * cos(ta0), tr2 * sin(ta0));
context.lineTo(tr * cos(ta2), tr * sin(ta2));
context.lineTo(tr2 * cos(ta1), tr2 * sin(ta1));
```

- 两条渲染路径在这里完全一致（都是 `Q/L/L`），没有 `arc()`，也就没有 6.2 的 epsilon 分歧；
- 但当 target 收拢时 `ta0 === ta1 === ta2`，两个 `lineTo` 的目标点相同，箭头退化成一条针状尖刺；
- 更糟的是若 `tr < headRadius`（内半径小于箭头高），`tr2 = tr - hr` 为负，箭头底边会被翻到圆心另一侧。实测 `ribbonArrow().radius(8)`（`hr` 默认 10）、target 收拢时输出含 `Q(0,0)->(0.123,1.996)` 与 `L(-0.492,-7.985)`，底边跨过原点。两条路径输出一致，但几何是错的。默认 `ribbon()` 无此问题。

### 6.5 其他良性差异（不影响几何）

| 场景 | 字符串路径 | Canvas | 说明 |
| --- | --- | --- | --- |
| 整圆弧（self-chord `[[5]]`，`W≈2π`） | `d3-path` 用两段 `A` 拼整圆 | 一次 `arc(...)`，扫角 2π | 几何相同，指令数不同 |
| 半径 0（`sr`/`tr` 为 0） | `d3-path` 先补 `M/L` 再因 `!r` 提前返回 | Canvas `arc` 半径 0 画成点 | 几何一致 |
| 角度落在 `2π` 接缝 | 两个路径都用角度递增方向画 | 同左 | 一致 |

---

## 7. 区分“局部端点收拢”与“整条弦被缩放”的复现输入

### 7.1 输入

```js
import {chord, ribbon} from "d3-chord";

const matrix = [[0, 10], [1, 0]];   // source: group 0, value 10, W=5.711987
                                    // target: group 1, value 1,  W=0.571199

// 情况 L：局部端点内缩（ribbon.padAngle）
const base = chord().padAngle(0)(matrix)[0];
console.log(ribbon().radius(100).padAngle(0.6)(base));

// 情况 G：整条弦被缩放（chord.padAngle）
const scaled = chord().padAngle(0.6)(matrix)[0];
console.log(ribbon().radius(100).padAngle(0)(scaled));
```

### 7.2 期望输出（实测，`radius=100`）

情况 L（局部，target 收拢）：

```
M29.552020666133966,-95.5336489125606
A100,100,0,1,1,-76.51013183028807,-64.390991041542
Q0,0,-28.173255684142973,-95.94929736144974
Q0,0,29.552020666133966,-95.5336489125606
Z
```

Canvas 侧：

```
M(29.552021,-95.533649)
arc(r=100, a0=-1.270796327, a1=3.841190316)      // 扫角 5.111987
Q(0,0)->(-28.173256,-95.949297)
arc(r=100, a0=4.426789648, a1=4.426789648)       // 零扫角：target 已钉死
Q(0,0)->(29.552021,-95.533649)
Z
```

情况 G（全局缩放，两端按同一比例变小，均不收拢）：

```
M6.123233995736766e-15,-100
A100,100,0,1,1,-99.58340073217485,9.11845922374371
Q0,0,-87.33839664773288,-48.70322854804681
A100,100,0,0,1,-56.46424733950359,-82.53356149096778
Q0,0,6.123233995736766e-15,-100
Z
```

Canvas 侧：

```
M(0,-100)
arc(r=100, a0=-1.570796327, a1=3.050281225)      // 扫角 4.621078
Q(0,0)->(-87.338397,-48.703229)
arc(r=100, a0=3.650281225, a1=4.112388980)       // 扫角 0.462108，非零
Q(0,0)->(0,-100)
Z
```

### 7.3 判别方法（三条互相印证的信号）

1. **某一端恰好为 0 扫角**：局部内缩会把窄端渲染扫角变成精确 0；全局缩放按 `k = (2π - padAngle·n)/total > 0` 等比缩小，非零数据永远不会得到 0。上述矩阵里，情况 L 的 target 扫角为 0、source 为 5.111987；情况 G 两端分别为 4.621078 / 0.462108。
2. **比例一致性**：全局缩放对两端的收缩比例相同。实测 `4.621078/5.711987 = 0.809014`、`0.462108/0.571199 = 0.809014`；局部的对应比例为 `5.111987/5.711987 = 0.894958` 与 `0`。
3. **数据本身是否被改写**：`ribbon.padAngle` 调用前后，`d.source.endAngle - d.source.startAngle` 保持 5.711987；`chord.padAngle` 生成的数据已是 4.621078，且组间被插入 `dx = padAngle` 的间隙。

若只想不依赖坐标、只看输入结构，可用：

```js
const a = chord().padAngle(0)(matrix)[0];
const b = chord().padAngle(0.6)(matrix)[0];
const sw = d => d.source.endAngle - d.source.startAngle;
const tw = d => d.target.endAngle - d.target.startAngle;
// 局部：sw(a) 不变，只有渲染后的角度变；全局：sw(b)/sw(a) === tw(b)/tw(a) === k
```

### 7.4 同时设置两层的常见误用

很多示例会写成 `chord().padAngle(0.01)` 且 `ribbon().padAngle(0.01)`。此时 chord 层已经按全局预算缩小了所有角宽，ribbon 层再以**绝对角** `0.01` 裁剪一次。对窄端而言这是双重扣减，收拢阈值也应相应理解为“缩小后角宽 <= 0.01”，而不是“原始 value <= 0.01”。

---

## 8. 复现与验证

在仓库根目录运行（无需改源码）：

```js
// 保存为任意目录下的 .mjs，用绝对路径 import 仓库 src/index.js
import {chord, chordDirected, ribbon, ribbonArrow} from "<repo>/src/index.js";

const TAU = 2 * Math.PI;
const span = (a0, a1) => ((a1 - a0) % TAU + TAU) % TAU;

// 1) 定位内缩端：非 directed 下 target 恒为窄端
const c = chord()([[0, 1], [0.02, 0]])[0];
console.log("source", c.source.index, span(c.source.startAngle, c.source.endAngle));
console.log("target", c.target.index, span(c.target.startAngle, c.target.endAngle));

// 2) 扫描 p，观察收拢阈值与 target 扫角
for (const p of [0, 0.123198, 0.123199, 0.1232, 0.15]) {
  console.log(p, ribbon().radius(100).padAngle(p)(c));
}

// 3) 对照 Canvas 指令流
const ops = [];
const ctx = {
  moveTo: (x, y) => ops.push(`M(${x},${y})`),
  lineTo: (x, y) => ops.push(`L(${x},${y})`),
  quadraticCurveTo: (cx, cy, x, y) => ops.push(`Q(${cx},${cy},${x},${y})`),
  arc: (x, y, r, a0, a1, ccw) => ops.push(`arc(${r},${a0},${a1},${!!ccw})`),
  closePath: () => ops.push("Z")
};
ribbon().radius(100).padAngle(0.123199).context(ctx)(c);
console.log(ops.join("\n"));
```

可观察到的判定点：

- `span(target)` 在 `p=0.1232` 时被钉到中点；`p=0.123199` 时仍在保留分支内（`W_after≈7.1e-7`）。
- 同一份 `p=0.123199` 下，字符串输出只有 1 个 `A`，Canvas 指令流有 2 个 `arc` → 命中第 6.2 节的分歧带。
- `p=0.15` 时 Canvas 仍有 2 个 `arc`，但第二个为零扫角；字符串只有 1 个 `A` → 命中第 6.3 节的指令流差异。

---

## 9. 修复方向提示（未改动代码）

诊断结论指向三个可独立处理的点：

1. **收拢规则本身**：把“超宽则钉中点”改成按比例压缩到 0（或直接跳过该端的弧，让两条边界曲线以固定端点为唯一交点）并不改变几何连续性，但会消除“宽度归零后仍保留一段不可见的零扫角 `arc()`”这一类指令流噪声。
2. **渲染器阈值**：`d3-path` 的 `arc()` 使用 `1e-6` 而 ribbon 使用 `1e-12`。要么让 ribbon 的保留下限不低于 `1e-6`（让两条路径在薄带内同时消隐），要么把这段薄带视为“已收拢”直接走中点分支，从而保证字符串与 Canvas 指令语义一致。
3. **箭头分支**：`tr2 = tr - headRadius` 需要钳制（例如 `max(0, tr - hr)`），否则内半径小于箭头高时箭头底边翻转，这一缺陷在两条渲染路径上是同时存在的。

---

### 附：本报告数值的采集环境

- Node `v24.14.1`
- `d3-path` `3.1.1`（`node_modules/d3-path/dist/d3-path.mjs`，`epsilon = 1e-6`）
- 仓库 `src/ribbon.js` 与 npm 包 `d3-chord@3.0.2` 的 bundle 对照 diff 为空
</content>
