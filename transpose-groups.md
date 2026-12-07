# 从「流出总量」迁移到「流入总量」：转置布局迁移评估

## 0. 结论速览

| 关注点 | 能否只靠替换布局入口（`chord()` → `chordTranspose()`） |
|---|---|
| 圆环节点表示的总量（角跨度） | **可以**。转置后 group `i` 的跨度由行和（流出）变为列和（流入），节点环绕顺序不变，仅弧度变化。 |
| 带的几何形状与端点位置 | **可以**，且转置后落在节点 `i` 弧段上的端点天然编码「流入 `i`」的流量，视觉语义自洽。 |
| 图例、点击事件把 `d.source` 当付款方 | **不可以**。无向弦布局的 `source`/`target` 是按端点宽度选出的**几何主次端**，不是业务上的付款方/收款方；转置后 `source.index` 恰好翻转为主要流量的**收款方**。 |
| 迁移后在数据上简单交换 `source` 和 `target` | **不够且会出错**。等值双向流、对角自转、零值单向流等情形下身份或金额必然错位（见第 5 节）。 |

**推荐方案**：布局入口换成 `chordTranspose()`，但在应用层增加一个「身份适配层」——业务方向一律以**原始矩阵 `M`** 为唯一事实源，通过节点 index 回查 `M[a][b]` / `M[b][a]` 来命名付款方与收款方，`d.source`/`d.target` 仅用于几何绘制。具体接入见第 6 节。

---

## 1. 三个布局入口与矩阵的行列含义

库导出三个入口（`src/index.js`），内部共用同一个 `chord(directed, transpose)` 工厂（`src/chord.js:28`）：

| 入口 | directed | transpose | group 跨度含义 | 端点身份语义 |
|---|---|---|---|---|
| `chord()` | false | false | 行和 = **流出总量** | 几何主次（宽端为 source） |
| `chordTranspose()` | false | true | 列和 = **流入总量** | 几何主次（宽端为 source） |
| `chordDirected()` | true | false | 行和 + 列和 = **吞吐总量** | 业务方向（source=付款方，target=收款方） |

约定业务矩阵 `M[i][j]` = 节点 `i` 付给节点 `j` 的金额（行=付款方/流出，列=收款方/流入）。

转置发生在布局内部，应用持有的矩阵不需要动（`src/chord.js:42-44`）：

```js
matrix = Float64Array.from({length: n * n}, transpose
    ? (_, i) => matrix[i % n][i / n | 0]   // 内部 T[i][j] = M[j][i]
    : (_, i) => matrix[i / n | 0][i % n]); // 普通布局 T[i][j] = M[i][j]
```

注意：库**没有**导出「directed + transpose」组合入口，因此带箭头的有向布局无法直接表达「环上只表示流入总量」（见 6.4 的限制说明）。

---

## 2. 节点角跨度：行和如何变成列和

无向分支的 group 求和（`src/chord.js:47-52`）：

```js
for (let i = 0; i < n; ++i) {
  let x = 0;
  for (let j = 0; j < n; ++j) x += matrix[i * n + j] + directed * matrix[j * n + i];
  k += groupSums[i] = x;
}
k = max(0, tau - padAngle * n) / k;
```

`directed = 0` 时 `groupSums[i] = Σ_j T[i][j]`，再由统一缩放因子 `k` 映射到 `[0, 2π]`：

- 普通布局：`groupSums[i] = Σ_j M[i][j]` —— **行和，流出总量**；
- 转置布局：`groupSums[i] = Σ_j M[j][i]` —— **列和，流入总量**。

实测（测试矩阵，见 `test/chord-test.js`）：

```
行和(流出) = [29630, 20230, 40290,  9850]   ← chord() 的 group.value
列和(流入) = [22949, 33054, 20006, 23991]   ← chordTranspose() 的 group.value
```

环绕顺序由 `groupIndex = [0..n-1]` 与 `sortGroups` 决定，转置只改数值不改顺序。实测无排序时两种布局节点顺序均为 g0→g1→…，仅各段弧度不同。因此**环上标签从「流出」改成「流入」，替换入口在几何层是充分且最小的改动**；`sortGroups`/`sortSubgroups` 也仍然有效（转置后子组排的是各笔流入的大小）。

另一条不应采取的路线：保留 `chord()`、仅把标签文案改成流入量。那样弧宽编码的仍是行和（流出），宽度与标签互相矛盾，属于误导性编码。

---

## 3. 带端点的主次选择：`source`/`target` 是几何概念，不是方向概念

这是迁移中最关键的一点。无向分支为每一对节点 `{i, j}` 只生成**一条**带，把两个方向的有向边合并表示（`src/chord.js:75-93`）：

```js
if (i < j) {
  chord = chords[i * n + j] || (chords[i * n + j] = {source: null, target: null});
  chord.source = {index: i, startAngle: x, endAngle: x += matrix[i * n + j] * k, value: matrix[i * n + j]};
} else {
  chord = chords[j * n + i] || (chords[j * n + i] = {source: null, target: null});
  chord.target = {index: i, startAngle: x, endAngle: x += matrix[i * n + j] * k, value: matrix[i * n + j]};
  if (i === j) chord.source = chord.target;
}
if (chord.source && chord.target && chord.source.value < chord.target.value) {
  const source = chord.source;
  chord.source = chord.target;   // 宽端强制成为 source
  chord.target = source;
}
```

由此得到三条事实：

1. **主次只看宽度**：值较大的端点被命名为 `source`，较小的为 `target`；两端等宽时不交换，保持 `i < j` 的低 index 端为 source。这是为绘制（`ribbon()` 的主半径弧、二次贝塞尔收束）服务的几何主次，与付款方向无关。
2. **端点宽度编码的流量随转置翻转**：
   - 普通布局中，落在节点 `i` 上的端宽 = `T[i][j] = M[i][j]`，即 **`i` 向 `j` 的流出**；
   - 转置布局中，落在节点 `i` 上的端宽 = `T[i][j] = M[j][i]`，即 **`j` 向 `i` 的流入**。

   也就是说，转置后「端在哪个节点上」的视觉语义反而与新的流入主题完全一致——端在 `i` 弧段上就表示一笔流入 `i` 的钱。
3. **`source.index` 在转置后系统性翻转**。由于 source 永远是宽端，而端宽的业务含义翻转，转置后 `source.index` 指向的是「主要流量的收款方」。实测 pair `{0,1}`（`M[0][1]=5871` 即 0→1，`M[1][0]=1951` 即 1→0）：

   | 布局 | source | target |
   |---|---|---|
   | `chord()` | `{index:0, value:5871}` | `{index:1, value:1951}` |
   | `chordTranspose()` | `{index:1, value:5871}` | `{index:0, value:1951}` |

   旧代码若在点击/图例里读 `d.source.index` 当付款方：普通布局下读到 0（恰好是主要付款方），转置后读到 1——而 1 实际上是这笔 5871 的**收款方**，身份解释正好反向。

补充：`sortChords` 的比较器用的是 `source.value + target.value`（`src/chord.js:7-14`），求和对翻转不敏感，所以带的绘制顺序稳定；**会出错的只有对单个端点身份/金额的解读，不影响整体布局顺序**。

---

## 4. 旧图例与点击事件具体会怎样错

假设现有应用基于普通 `chord()` 形成了两条隐含约定：

- 图例/着色：按 `d.source.index` 给带着色或生成图例项（「付款方 = source 节点」）；
- 点击：点击带时用 `d.source` / `d.target` 弹出「某付款方向某收款方付了 source.value 元」。

替换为 `chordTranspose()` 后：

1. **图例身份反向**：主要流量的收款方占据 source 位，图例把收款方标成付款方；按 source 节点着色的带会整体「变色」到对端节点。
2. **点击弹窗方向反向**：`d.source.index` 命名的付款方实际是收款方。
3. **金额张冠李戴的隐患独立存在**：端点对象的 `value` 永远等于「落在该节点弧段上那一笔」的金额。转置后 source 端携带的 value 是对方付过来的钱；即便通过交换把 index 掰回去，value 仍附着在原节点上（见 5.1）。
4. **一条带本身合并了两条有向边**：无向弦对 `{a,b}` 只有一条路径，端点分别承载 `M[a][b]` 与 `M[b][a]`。整条带的点击事件在数据结构上无法区分用户想问哪个方向，必须由应用结合两个矩阵单元自行表达。

---

## 5. 为什么单纯交换 `source` 和 `target` 仍会解释错误

把每个弦对象做 `{source: d.target, target: d.source}` 的粗暴交换，只能在**一部分**非对称情形下恢复普通布局的 index 排布，且代价是引入金额错误。逐类分析：

### 5.1 非对称双向流：index 可能复原，金额必然错位

交换的是对象引用，而 `value` 随对象走。实测单向流 `M = [[0,100],[0,0]]`（0 付给 1 共 100，反向为 0）：

```
chordTranspose() 原始: source={index:1, value:100}  target={index:0, value:0}
粗暴交换后:            source={index:0, value:0}    target={index:1, value:100}
```

index 看似回到了普通布局的「0 为 source」，但应用读 `d.source.value` 当付款金额时得到 **0**——真实付款方 0 的付款额 100 被挂到了 target 上。对测试矩阵的 `{0,1}`（5871/1951）同理：交换后 source 是 `{0, 1951}`，会把 1951 这笔反向小钱报成 0 的付款额。

### 5.2 等值双向流：交换反而破坏原本正确的身份

当 `M[i][j] = M[j][i]` 时两端等宽，宽度比较不触发交换，tie 由 `i < j` 决定低 index 端为 source；转置矩阵对此对称，两种布局结果相同。实测 `M = [[10,20],[20,0]]` 的 pair `{0,1}`：两种布局下均为 `source={index:0,value:20}`。此时再做交换会把 source 翻成 index 1，**凭空制造错误**。

更深一层：等值对流本就不存在「唯一付款方」——一条带同时编码两笔金额相等、方向相反的交易，任何单值身份标签都是任意的，正确做法是 UI 上明示「双向等值」。

### 5.3 对角自转 `i === j`：source 与 target 是同一对象

`src/chord.js:85` 明确 `chord.source = chord.target`。交换是自赋值，无法拆出付款方/收款方；业务上这是节点内部流转（自转），必须单独标注而不是套用方向模板。

### 5.4 零值/单向流：零宽度端仍占位

子组过滤条件是 `matrix[i*n+j] || matrix[j*n+i]`（`src/chord.js:75`），只要一个方向非零，带就存在，零值端仍以 `value: 0` 的对象形式保留。交换后付款方端读到 0 元，收款方端读到全额，方向与金额同时颠倒。

### 5.5 依赖角度位置的交互额外脆弱

`sortSubgroups` / `sortGroups` 只重排角度、不改变 index 身份。若点击命中逻辑是按角度区间推断端点而非读 `index`，转置后子组顺序变化会让角度推断整体失配。交互应始终以端点对象的 `index` 为准，不要从 `startAngle` 反推节点。

### 5.6 有向箭头场景不适用此交换

`ribbonArrow()` 的箭头画在 target 端（`src/ribbon.js:69-73`）。无向弦的 target 是窄端而非业务收款方，转置后箭头指向会与资金方向相反；靠交换 source/target 修箭头同样逃不过 5.1–5.3 的问题。需要箭头语义时应走有向布局路线（见 6.4），而不是给无向弦加箭头。

**小结**：交换 source/target 隐含的假设是「宽端 = 付款方」这条经验规则在转置后仍成立。实际上它只在「双向金额严格不等、且应用只取 index 不取 value、且不出现对角/等值/零值」的狭窄交集里碰巧可用；一旦读取金额或遇到边界情形就必然误读。

---

## 6. 同时保留业务方向与交互身份的接入方案

### 6.1 分层原则

```
几何层：chordTranspose()  →  groups（流入总量弧段）+ chords（带的角度/宽度/端点 index）
事实层：原始矩阵 M（不转置）→  唯一的业务方向与金额来源
适配层：由 chord 两端的 index 回查 M，产出 payer/payee/amount 供图例与点击使用
```

`d.source`/`d.target` 此后只服务 `ribbon()` 绘制（或 `ribbon().source()/.target()` 访问器），**任何业务代码都不再直接读取它们的身份含义**。

### 6.2 布局入口替换

```js
import {chordTranspose, ribbon} from "d3-chord";

const layout = chordTranspose().padAngle(0.044).sortSubgroups((a, b) => b - a);
const chords = layout(M);          // M 保持行=付款方 的原始约定，不做转置
// chords.groups[i].value === Σ_j M[j][i]  —— 节点 i 的流入总量
```

### 6.3 身份适配层（图例、Tooltip、点击共用）

```js
// 一条带连接的无序节点对：index 永远可靠，与 source/target 命名无关
function pairOf(d) {
  const a = d.source.index, b = d.target.index;
  return [Math.min(a, b), Math.max(a, b)];
}

// 业务身份完全回查原始矩阵，金额也取自矩阵单元而非 d.*.value
function resolveFlow(d, M) {
  const [a, b] = pairOf(d);
  const ab = M[a][b];   // a → b
  const ba = M[b][a];   // b → a
  if (a === b) return {kind: "self", node: a, amount: M[a][a]};
  const directions = [
    {payer: a, payee: b, amount: ab},
    {payer: b, payee: a, amount: ba}
  ].filter(e => e.amount > 0);
  const dominant = ab === ba ? null
      : (ab > ba ? directions[0] : directions[1]); // 严格不等才有唯一主付款方
  return {kind: dominant ? "dominant" : "tie", directions, dominant};
}
```

各交互点的落地约定：

- **图例/着色**：颜色键改用稳定的无序对键 `` `${a}-${b}` `` 或固定的节点配色，禁止用 `source.index` 作键，转置后颜色不再翻转；图例文案通过 `resolveFlow` 生成，等值对流显示两个方向条目并标注「双向等值，无唯一付款方」。
- **整条带点击/Tooltip**：列出 `directions` 两笔明细（付款方→收款方 + 各自金额）；存在 `dominant` 时可额外标注主要付款方；对角自转走 `kind: "self"` 模板。
- **端点级点击（利用转置后的几何语义）**：转置后落在节点 `i` 上的端点编码的正是流入 `i` 的流量 `M[j][i]`。可按点击命中的端点取其 `index`（命中端 = 收款方，对端 = 付款方，金额 = 该端 `value`，与 `M[j][i]` 一致可交叉校验）；这是转置布局自带的便利，但仍建议用矩阵回查做校验，不要用 source/target 的命名。
- **金额来源**：统一从 `M` 单元读取，避免 5.1 的 value 错位；`d.source.value` 只用于几何宽度。
- **排序**：现有 `sortGroups`/`sortSubgroups`/`sortChords` 配置可原样保留，它们只影响角度与绘制顺序。

### 6.4 有向箭头需求的限制

若产品要求带箭头表达资金方向，现有 `chordDirected()` 有两处不匹配：

1. 没有导出 transpose 组合（工厂支持参数但未暴露入口）；
2. 有向分支的 group 求和是 `T[i][j] + T[j][i]`（`src/chord.js:49` 的 `directed *` 项），即行和加列和的**吞吐总量**，即使新增 `chordTransposeDirected()` 入口，环上跨度也不是纯流入量，且其 source/target 赋值（`src/chord.js:62-71`）基于内部转置矩阵，箭头方向会相对原始业务矩阵反转，需要同步改造身份映射。

因此本期迁移建议停留在「无向转置 + 适配层」；箭头需求应单独立项，在库内新增入口时连同 group 求和口径与端点身份一起设计，并补测试锁定 `M` 与 `T` 的映射关系。

### 6.5 测试建议

迁移时为适配层补充用例，固定以下不变量：

1. `chordTranspose()(M).groups[i].value === Σ_j M[j][i]`（流入口径）；
2. 任一带的两端 index 构成的无序对与普通布局一致（拓扑不变）；
3. `resolveFlow` 在非对称、等值对流（`M[i][j] === M[j][i]`）、对角（`i === j`）、单向零值（一个方向为 0）四类输入下的付款方/金额输出；
4. 图例颜色键在 `chord()` 与 `chordTranspose()` 下对同一节点对保持一致。

---

## 附录：实测数据（验证脚本结论）

测试矩阵（行=付款方）：

```
M = [
  [11975,  5871, 8916, 2868],
  [ 1951, 10048, 2060, 6171],
  [ 8010, 16145, 8090, 8045],
  [ 1013,   990,  940, 6907]
]
行和(流出) = [29630, 20230, 40290, 9850]
列和(流入) = [22949, 33054, 20006, 23991]
```

- `chord()` 的 `groups.value` 逐位等于行和；`chordTranspose()` 逐位等于列和，节点环绕顺序不变。
- pair `{0,1}`：普通布局 source=`{0,5871}`；转置后 source=`{1,5871}`——source 指向主要流量的收款方，证实身份翻转。
- 单向流 `[[0,100],[0,0]]`：转置后交换 source/target 得到 source=`{0, value:0}`，证实粗暴交换导致金额错位。
- 等值对流 `[[10,20],[20,0]]` 的 pair `{0,1}`：两种布局均为 source=index 0，交换反而翻转正确身份，证实 tie 情形不可交换。
- 对角单元：`chord.source === chord.target` 为同一对象，交换无效。
