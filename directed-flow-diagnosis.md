# Directed Chord 双向不等流量诊断报告

> 范围：`src/chord.js`（布局）与 `src/ribbon.js`（渲染）
> 基准：本仓库源码与官方 `d3-chord@3.0.2` 发布包逐字一致（已用 `npm pack d3-chord@3.0.2` 比对），因此下文所述"实现行为"即上游官方行为，本仓库没有私自改动布局算法。
> 复现脚本与数值均由 Node v24 直接 import `src/chord.js` / `src/ribbon.js` 跑通。

## 0. 结论速览

对于"一对节点之间双向流量不相等"的输入（下文统一用 `matrix[i][j]` 表示**从 i 流出、流入 j** 的量）：

| 观察到的现象 | 最可能的根因类别 | 是否代码缺陷 |
|---|---|---|
| 用 `chord()` 只画出**一条**带子，两端宽度不等且方向读反 | 渲染层误读（无向布局 + 无箭头 ribbon 的固有歧义） | 否，是 API 选型问题 |
| 用 `chordDirected()` 后方向整体对调（A→B 画成 B→A） | 输入矩阵转置错误（行列语义装反） | 否，是数据装配问题 |
| group 角跨度比预期"大一倍" / 两个节点各占半圆 | 对 directed 组总量口径的误读（含流入+流出） | 否，是口径理解问题 |
| 期待 directed 输出的 chord 端点为 null 或单端 | 与实际实现不符的猜测 | 否，实测两端都被填充 |
| 全零矩阵、负输入等边界 | 实现层面的健壮性局限 | 部分是（见 §5） |

**核心判断**：当前实现对"双向不等流量"在数学上是自洽的，不存在把 100/30 算错的实现 bug；绝大多数"角跨度或方向误读"来自**矩阵方向约定**与**渲染层选型**，而不是布局公式本身。

---

## 1. 数据模型与两条代码路径

三个工厂共用同一个内部函数 `chord(directed, transpose)`（`src/chord.js:28`）：

| 工厂 | directed | transpose | 语义 |
|---|---|---|---|
| `chord()`（默认导出） | false | false | 无向：一对节点合并成一条 ribbon |
| `chordTranspose()` | false | true | 无向，但先把矩阵转置 |
| `chordDirected()` | true | false | 有向：每个非零矩阵元一条独立 ribbon |

矩阵扁平化（`src/chord.js:42-44`）：

```js
matrix = Float64Array.from({length: n * n}, transpose
    ? (_, i) => matrix[i % n][i / n | 0]          // 转置：取 [列][行]
    : (_, i) => matrix[i / n | 0][i % n]);        // 常规：取 [行][列]
```

- 常规路径下标 `i*n + j` 即原 `matrix[i][j]`，**行 i = 流出端（source 侧），列 j = 流入端（target 侧）**。
- transpose 路径把行列对调，等价于把整张图的收支方向整体反转。

### 贯穿全文的标准用例

```
matrix = [[0, 100], [30, 0]]     // A→B = 100，B→A = 30，无自环
```

---

## 2. directed 布局如何计算组总量、弦数量与 source/target 端点

### 2.1 组总量 groupSums（`src/chord.js:47-52`）

```js
for (let i = 0; i < n; ++i) {
  let x = 0;
  for (let j = 0; j < n; ++j)
    x += matrix[i * n + j] + directed * matrix[j * n + i];
  k += groupSums[i] = x;
}
k = max(0, tau - padAngle * n) / k;
```

- **directed = 1**：`groupSums[i] = 行和(流出) + 列和(流入)`。每个节点的弧段同时为"付款端"和"收款端"预留角度，这正是题目要求的"两个端点必须同时表达"。
- **directed = 0**：`groupSums[i] = 行和`，只按一个方向计总量。
- `k` 是"数值 → 弧度"的全局比例：`k = (2π − padAngle·n) / 所有 groupSums 之和`。

标准用例手算（padAngle = 0）：

| 口径 | node 0 | node 1 | 总量 | k |
|---|---|---|---|---|
| directed（入+出） | 100+30 = **130** | 30+100 = **130** | 260 | 2π/260 ≈ 0.02417 |
| undirected（仅行和） | **100** | **30** | 130 | 2π/130 ≈ 0.04833 |

实测输出（`trace.mjs`）：

```
chordDirected:  node0 span=3.1416 value=130 | node1 span=3.1416 value=130   ← 各占半圆
chord():        node0 span=4.8332 value=100 | node1 span=1.4500 value=30    ← 100:30 分整圆
```

**"角跨度误读"的第一来源**：directed 下每个节点的弧长是其**总吞吐（收入+支出）**，所以即便 A→B 与 B→A 严重不等，两个节点的 group 仍可能等长（本例都为 130，各占 π）。若按无向布局的直觉去读，就会误以为"流量被算成相等了"。实际上不等关系被保留在 group **内部的子段**里，而不是 group 的总跨度上。

### 2.2 弦（chord）数量

directed 分支（`src/chord.js:62`）：

```js
const subgroupIndex = range(~n + 1, n)
    .filter(j => j < 0 ? matrix[~j * n + i] : matrix[i * n + j]);
```

- `range(~n+1, n)` 生成 `[-n, -(n-1), …, -1, 0, 1, …, n-1]`，共 2n 个候选。
- 负数编码 `j = -p-1`（即 `p = ~j`）代表**流入**项 `matrix[p][i]`；非负数 `j` 代表**流出**项 `matrix[i][j]`。
- filter 用真值判断剔除零项。
- 每个幸存的矩阵元 `(p, q)` 只对应**一条** chord，在流出节点 p 处写 `source`、在流入节点 q 处写 `target`，两个端点在各自 group 的遍历中被先后填充。

因此标准用例产出 **2 条 chord**（而不是无向的 1 条）：

```
chord[0]  source=node0 v=100  target=node1 v=100   // A→B
chord[1]  source=node1 v=30   target=node0 v=30    // B→A
```

> 实测澄清一个常见猜测：directed 输出的每条 chord **source 与 target 都非 null 且 value 相等**（同一笔流量在两端各占一个等宽子段）。`{source:null,target:null}` 只是稀疏数组 `chords` 的占位初值，零元在 filter 阶段已被剔除，`Object.values(chords)`（`src/chord.js:100`）不会带出空壳。

### 2.3 source / target 端点与角度累计

```js
if (j < 0) {                                          // 流入：当前节点 i 是 target
  chord.target = {index: i, startAngle: x, endAngle: x += matrix[~j*n+i] * k, value: ...};
} else {                                              // 流出：当前节点 i 是 source
  chord.source = {index: i, startAngle: x, endAngle: x += matrix[i*n+j] * k, value: ...};
}
```

- 每个 group 内用同一个游标 `x` 从 group 起点顺序累加，子段弧长 = `value × k`，所以**角度严格正比于流量**，100 的子段宽度永远是 30 的 10/3 倍。
- 默认顺序：流入子段（负索引，按对手节点编号）排在前，流出子段排在后。标准用例 node0 上：`[0, 0.725)` 是 B→A 的 30（收款端），`[0.725, π)` 是 A→B 的 100（付款端）；node1 上：`[π, 5.558)` 是 A→B 的 100（收款端），`[5.558, 2π)` 是 B→A 的 30（付款端）。
- `sortSubgroups` 的比较器对流入项取负号（`src/chord.js:63`，`-matrix[~a*n+i]`），目的是让流入/流出两类在同一数值坐标轴上可比较，而不是给数值加负号。

### 2.4 无向路径的对照（误读的关键放大器）

`chord()` 分支（`src/chord.js:74-92`）把 `(i,j)` 与 `(j,i)` 合并到同一条 chord，并在两端都填充后执行：

```js
if (chord.source && chord.target && chord.source.value < chord.target.value) {
  // 交换 source / target
}
```

标准用例下只剩 1 条 ribbon：source 端宽 = 100 对应的 4.833 rad，target 端宽 = 30 对应的 1.450 rad。这里的 source/target **不再表示收付方向，只表示"哪一端数值大"**。这是无向合并的几何需要（一条带子两端可以不等宽），但它牺牲了方向语义。

---

## 3. 渲染层如何消费这些端点（`src/ribbon.js`）

1. `ribbon()` 通过 `defaultSource/defaultTarget` 取 `d.source` / `d.target`，各自读 `startAngle/endAngle/radius`（`ribbon.js:6-24, 46-55`）。
2. 普通 ribbon 的路径：source 端画弧 → 二次贝塞尔收敛到 target 端 → target 端画弧 → 回到 source（`ribbon.js:66-80`）。**路径本身不带任何方向标记**，两端几何完全对称，仅宽度可能不同。
3. `ribbonArrow()`（`ribbon.js:132-134`，`headRadius` 默认 10）在 target 端把圆弧换成箭头三角：

   ```js
   context.quadraticCurveTo(0, 0, tr2 * cos(ta0), tr2 * sin(ta0));
   context.lineTo(tr * cos(ta2), tr * sin(ta2));   // 箭头尖落在 target 弧中点
   context.lineTo(tr2 * cos(ta1), tr2 * sin(ta1));
   ```

   箭头尖指向 **target = 流入/收款端**，这是整张图唯一可靠的方向视觉线索。
4. 实测（`render.mjs`，radius=200）：directed 两条 chord 用普通 ribbon 渲染时，每条自身两端等宽（483.3 与 145.0），若不上色/不打箭头，观众只能靠"哪条带子连到哪个子段"推断方向；换成 `ribbonArrow` 后箭头明确落在收款端。

**"方向误读"的渲染层成因**：

- 用 `chordDirected()` 却配普通 `ribbon()`：数据里方向是对的，但画面没有方向编码，双向两条带子容易被看成一条装饰。
- 用 `chord()`（无向）配任何 ribbon：只有一条两端不等宽的带子，且 source/target 已按"大端为 source"重排，**方向信息在布局阶段就已丢失**，渲染层无法恢复。

---

## 4. 三类可能原因的区分与判别方法

### 类别 A：实现错误（本仓库可排除，仅余边界健壮性项）

判据：用已知小矩阵手算 groupSums、k、各子段角度，与输出逐项对比。

- 标准用例手算与实测完全吻合，`npx vitest run` 8/8 通过，且源码与官方 3.0.2 一致 → **不存在方向性计算错误**。
- 仍值得记录的实现层局限（非本次主诉，但属真实缺陷面）：
  1. **全零矩阵**：`k = .../0 = Infinity`，不抛错但所有角度为 0，输出空 group（实测 `directed 全零` 场景 span 全为 0）。
  2. **负值输入**：filter 用真值判断、角度直接累加，负值会产生反向（endAngle < startAngle）子段并破坏游标，没有任何校验。
  3. **非方阵 / 行列不齐**：扁平化按 `n = matrix.length` 假设每行长度为 n，参差数组会读到 `undefined → NaN`。
  4. 无向路径的 source/target 交换依赖行侧值比较，转置输入下"大端"标签随之翻转，语义本就仅限几何用途。

### 类别 B：输入矩阵转置错误（方向整体反掉时的首查项）

判据：方向是**系统性整体反转**（每一对节点的收付都对调），而不是个别子段错乱。

- 约定是 `matrix[i][j] = i → j`（行 = 付款/source，列 = 收款/target）。若上游数据按"列 = 流出"装配（常见于 pandas/crosstab、R `table`、某些 CSV 透视表），就会整体转置。
- 实测对照（`trace2.mjs` 场景 E）：同一组数据，转置后 A→B 的 100 变成从 node1 出发的 chord，node0 上 100 的子段从流出区挪到流入区，角跨度数值不变但收支身份互换。
- 快速判别：取一笔你确定方向的边（如"甲方付给乙方 100"），检查 `matrix[甲方序号][乙方序号]` 是否为 100；若 100 落在反方向格子，即为转置错误。
- 注意 `chordTranspose()` 是官方提供的**显式转置开关**，可作为数据修正的临时手段，但它同时改变 groupSums 口径，语义上应优先在数据层修正矩阵。

### 类别 C：渲染层误读（方向看着"没表达"时的首查项）

判据：打印出的 chord 数组里 source/target 与 value 都正确，但 SVG 上读不出方向或误以为流量相等。

- C1：`chordDirected()` + 普通 `ribbon()` → 方向无视觉编码，应换 `ribbonArrow()`。
- C2：误用 `chord()` 处理有向数据 → 双向被合并、方向在 §2.4 的交换中丢失，必须改用 `chordDirected()`。
- C3：把 group 总弧长当作单边流量读 → directed group 含入+出（§2.1），不等量体现在组内子段而非组总长。
- C4：自环 `matrix[i][i]` 在 directed 下 source 与 target 落在同一 group 的两个相邻子段（实测 0→0 自环 source `[0.785,0.982]`、target `[0.589,0.785]`），普通 ribbon 会画成一条绕回自身的带子，不用箭头几乎无法读方向。

### 一张对照表

| 症状 | A 实现错误？ | B 转置错误？ | C 渲染误读？ | 一分钟判别 |
|---|---|---|---|---|
| 所有边方向同时反 | 否 | **是** | 否 | 抽查一条已知边的矩阵格子 |
| 个别子段角度数值错 | 需手算 k 复核 | 否 | 否 | 本仓库实测可排除 |
| 数据对、画面无方向 | 否 | 否 | **是（C1/C2）** | 控制台打印 chord 的 source.index→target.index |
| 两节点等长误以为等量 | 否 | 否 | **是（C3）** | 看 group 内子段 value，而非 group value |
| 全零/负值出 NaN、零跨度 | **是（健壮性）** | 可能 | 否 | 检查输入值域 |

---

## 5. 保持旧 API 形状的修复建议

约束：不改变 `chord()/chordDirected()/chordTranspose()/ribbon()/ribbonArrow()` 的签名、返回结构（`chords[].source/target`、`chords.groups`）与访问器链式写法，现有 8 个测试与官方数值快照必须继续通过。

### 建议 1（首选，零代码风险）：文档化约定 + 渲染选型纠正

- 在 README 中写明：**行 = source/付款端，列 = target/收款端；directed group 弧长 = 流入+流出**；有向数据必须 `chordDirected()` 配 `ribbonArrow()`。
- 这能消除类别 C 的全部四种误读，且不动任何运行时代码，API 形状 100% 保持。

### 建议 2（可选，数据层辅助）：转置自检工具，而非改布局

在应用侧（不进核心布局）提供一个纯函数，例如 `isTransposed(matrix, knownEdge)` 或直接指导用户用 `matrix[from][to]` 断言；不要修改 `chord.js` 的转置分支，以免破坏 `chordTranspose()` 的既有契约。类别 B 由此在数据进入布局前被拦截。

### 建议 3（可选，健壮性增强，保持返回形状）：输入校验

在 `chord(matrix)` 入口处增加**只抛错不改返回结构**的守卫：

- 方阵检查：任一行 `length !== n` 抛 `Error("matrix must be square")`；
- 非负有限数检查：`!Number.isFinite(v) || v < 0` 抛错；
- 全零时提前返回现有形状的零角度结果（当前行为已不崩，可显式化并补测试）。

这些只在非法输入时触发，合法矩阵的输出数值与现有快照完全一致，不影响 API 形状。

### 建议 4（如确需在无向 ribbon 上保留方向，新增不修改）

不要改 `chord()` 的合并/交换逻辑（那会破坏官方快照与下游依赖）。若业务要求"一条带子表达双向不等流"，应：

- 继续用 `chordDirected()` 生成两条独立 chord（收付两端各自等宽、角度正比于各自流量），用 `ribbonArrow()` 区分方向，并以颜色/透明度区分两笔流量；
- 或在**应用层**包一层适配函数把两条 directed chord 喂给自定义 ribbon，而不是改动核心库的 source/target 语义。

### 取舍说明

| 方案 | 改动面 | 能否修 B 转置 | 能否修 C 误读 | 对旧 API/快照的影响 |
|---|---|---|---|---|
| 1 文档+选型纠正 | 仅文档 | 间接 | **是** | 无 |
| 2 数据层自检 | 应用侧 | **是** | 否 | 无 |
| 3 输入守卫 | chord 入口 | 否 | 否 | 仅非法输入抛错，合法路径不变 |
| 4 directed+arrow 组合 | 应用用法 | 否 | **是** | 无 |

不建议的"修复"：把 directed 改成单端 null、改 groupSums 只计流出、或交换既有 source/target 赋值——这些都会改动返回数据的形状或官方数值快照，违背保持旧 API 的约束，且把当前正确的方向语义改坏。

---

## 6. 回到入端与出端的对应关系

整条链路的方向身份可以用一句话闭环：

> **矩阵的行索引 i 是出端（付款端 / source），列索引 j 是入端（收款端 / target）；`chordDirected` 在出端节点的 group 内写 `chord.source` 子段、在入端节点的 group 内写 `chord.target` 子段，两段共享同一个 `value` 与等宽角度；`ribbonArrow` 再把箭头尖落在 target 子段中点。**

因此对标准用例 `[[0,100],[30,0]]`：

- 100 这笔：出端 = node0 的流出子段 `[0.725, π)`，入端 = node1 的流入子段 `[π, 5.558)`，箭头指向 node1；
- 30 这笔：出端 = node1 的流出子段 `[5.558, 2π)`，入端 = node0 的流入子段 `[0, 0.725)`，箭头指向 node0；
- 两个 group 各占半圆（130 = 100+30 的总吞吐），但**每个 group 内部都同时承载了自己的付款端与收款端两个子段**，不等流量由子段弧长 100:30 精确表达——出端与入端在数据结构、角度分配和渲染箭头三个层面始终一一对应，没有被合并或反转。
