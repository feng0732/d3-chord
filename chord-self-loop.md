# 自环（对角线）在 d3-chord 布局中的契约分析

> 分析对象：`d3-chord@3.0.2`（本仓库，分支 `task/483`，提交 `4870695`，ES module 源码位于 `src/`）
> 分析问题：关系矩阵对角线上的自环权重，如何影响**组角跨度**、**source/target 归属**与**最终弦集合**；它与**零值**、**非对称流量**共存时的契约边界在哪里；以及用什么最小例子能区分「组总量正确但弦错误」与「弦正确但角跨度错误」。
>
> 所有数值结论均由可重跑的探针实测得到：
>
> ```bash
> node analysis/self-loop-check.mjs        # 退出码 0 表示全部断言通过
> ```
>
> 完整转录存档：`analysis/self-loop-check.out.txt`；探针源码：`analysis/self-loop-check.mjs`。
> 基线核对：`npx vitest run` → 2 个测试文件 / 8 个测试全部通过；`npm run lint` 通过；`npm run prepublishOnly` 构建成功，且 `dist/d3-chord.mjs` 对同一矩阵给出与 `src/` 完全一致的结果。

---

## 0. 一句话结论

在默认的无向布局 `chord()`（即 `chord(false, false)`，`src/chord.js:16-18`）中：

1. **自环权重 `M[i][i]` 被计入第 `i` 组的行总量 `groupSums[i]`，且只计一次**；组的角跨度与组内所有弦端角楔共用同一个累加器 `x`，因此自环按全局比例 `K = (τ − padAngle·n) / ΣM` 展开为组内**一个连续角楔**，宽度恰为 `K·M[i][i]`（`src/chord.js:47-53, 85, 93`）。
2. 对角线在 `i === j` 分支里先被写成 `chord.target`，随后 `chord.source = chord.target`——**source 与 target 是同一个端点对象引用**（`src/chord.js:84-85`）。值交换逻辑因两侧值相等、严格小于不成立而不会触碰自环（`src/chord.js:87-91`）。
3. 最终弦集合是「每个至少有一个非零方向的无序对 `{i,j}` 一条弦」：**每条非零对角线恰好产生一条 `source === target` 的自环弦**；它在 `ribbon()` 中走「一段外弧 + 一条以圆心为控制点的二次曲线闭合」的扇区路径，**不产生连接两个不同组的跨组带状路径**（`src/ribbon.js:66-80`，关键短路在 `src/ribbon.js:68`）。
4. 当自环与零值/非对称流量共存时，最容易被误判的是跨组对的 **source/target 角色会按两端权重大小交换**，而零方向仍会留下一个 `startAngle === endAngle` 的零宽端点；组台账（`groups`）与弦台账（`chords`）是两个必须分别校验、且通过角楔累加器保持一致的表面。

---

## 1. 现有布局实现的数据流

入口 `chord(matrix)`（`src/chord.js:34-103`）的执行顺序：

```
matrix (n×n)
  │  ① 数值化拷贝为 Float64Array M；transpose=true 时按转置取值     src/chord.js:42-44
  │
  │  ② 组总量与全局角度比例                                        src/chord.js:47-53
  │     groupSums[i] = Σ_j ( M[i*n+j] + directed·M[j*n+i] )
  │     T = Σ_i groupSums[i]
  │     K = max(0, τ − padAngle·n) / T      ← 每单位权重对应的弧度
  │     dx = K ? padAngle : τ/n             ← 每组之后的角隙
  │
  │  ③ 按 groupIndex（可 sortGroups）逐组扫描，共享累加器 x         src/chord.js:56-97
  │     x0 = x；groups[i].startAngle = x0
  │     subgroupIndex = 组 i 内非零方向的下标（默认模式）          src/chord.js:75
  │     对每个 j 推进 x，并把角楔挂到某条 chord 的 source/target：
  │        i <  j → chords[i*n+j].source = {index:i, [x, x+=M[i][j]·K], value:M[i][j]}   :81
  │        i >  j → chords[j*n+i].target = {index:i, [x, x+=M[i][j]·K], value:M[i][j]}   :84
  │        i === j→ 同上写 target，然后 chord.source = chord.target                    :85
  │     两端齐备后按 value 严格小于交换 source/target 引用          :87-91
  │     groups[i] = {index:i, startAngle:x0, endAngle:x, value:groupSums[i]}            :93
  │     x += dx                                                         :95
  │
  │  ④ Object.values(chords) 去掉稀疏数组空洞；挂 .groups；可选排序  src/chord.js:100-102
```

三个关键结构事实决定了自环行为：

- **组跨度与弦角楔是同一个 `x` 的两段读数**：`groups[i].endAngle` 就是组内所有子组角楔依次 `x += value·K` 之后的 `x`（外加尚未加 `dx`）。因此在当前实现里，「组跨度」与「组内弦楔之和」在构造上不可能不一致。
- **弦槽按无序对编码**：无论 `i<j` 还是 `i>j`，跨组对 `{i,j}` 都落在同一个槽 `chords[min(i,j)*n + max(i,j)]`；对角线落在 `chords[i*n+i]`（`src/chord.js:80, 83`）。
- **`Object.values` 只丢弃数组空洞，不删除任何已创建的弦对象**（`src/chord.js:100` 的注释 “Remove empty chords” 有误导性）。弦的创建由第 75 行的真值过滤控制，而不是由权重是否为零控制。

`ribbon()` 侧（`src/ribbon.js:44-83`）对一条弦生成路径：画 source 端外弧（`:66-67`）；**仅当 source 与 target 的角度区间不完全相同**时才画两端之间的连接段与 target 外弧（`:68-78`）；最后用一条二次曲线回到 source 弧起点并闭合（`:79-80`）。

---

## 2. 对角线权重如何影响组角跨度

### 2.1 公式（默认 `chord()`，`directed=false`）

由 `src/chord.js:49`，`directed` 为假时第二项乘以 `0`，所以：

\[
\text{groupSums}[i] = r_i = \sum_{j=0}^{n-1} M_{ij}
\]

即**第 `i` 行的行和，对角线 `M_{ii}` 恰好出现一次**。令

\[
T = \sum_i r_i = \sum_{i,j} M_{ij},\qquad
K = \frac{\tau - p\,n}{T}\quad (p=\text{padAngle},\; pn<\tau,\; T>0)
\]

则第 `i` 组的数据角跨度（不含组后隙）为：

\[
S_i = \text{groups}[i].\text{endAngle} - \text{groups}[i].\text{startAngle}
    = K\,r_i
    = K\Big(\underbrace{M_{ii}}_{\text{自环}} + \sum_{j\ne i} M_{ij}\Big).
\]

自环 `d_i = M_{ii}` 对本组跨度的直接贡献是 **`K·d_i`**。同时 `d_i` 进入分母 `T`，所以它还通过全局比例 `K` **间接缩放所有组**（包括别的组）。固定其余项、把 `d_i` 增加 `Δ` 时：

\[
T' = T+\Delta,\qquad K'=\frac{\tau-pn}{T+\Delta},\qquad
S_i' = \frac{(\tau-pn)(r_i+\Delta)}{T+\Delta}.
\]

也就是说，加大自环会让本组占比上升，但会压缩每单位权重对应的弧度，其他组的绝对角跨度也会变小——这是「自环参与组总量」的全局含义，而不只是本组变长。

### 2.2 角隙与圆周长守恒

每组数据扫描结束后执行 `x += dx`（`src/chord.js:95`），其中 `dx = padAngle`（正常缩放时，`src/chord.js:53`）。`n` 个组各带一个 `p` 的隙，合计 `n·p`，与第 52 行预留的 `padAngle*n` 对冲，因此：

\[
\sum_i S_i = \tau - pn,\qquad \sum_i S_i + n p = \tau.
\]

注意 `groups[i].endAngle` 记录在 `x += dx` **之前**（`src/chord.js:93`），所以组的 `endAngle` 与下一组的 `startAngle` 之间隔着 `p`；最后一组的尾隙就是从末组 `endAngle` 绕回 `0` 的那段。已有测试 `test/chord-test.js:67-72`（`padAngle=0.05`）中末组 `endAngle = 6.23318530 = τ − 0.05`，与此完全吻合。

> 两个 `padAngle` 不要混淆：`chord().padAngle()` 是**布局期组间角隙**（影响 `groups` 角度）；`ribbon().padAngle()` 是**渲染期每条带两端的内缩量**（`src/ribbon.js:48, 59-64`），当端楔宽度不足以容纳两侧半隙时会把该端折叠成中点（零宽端自然退化为点）。

### 2.3 实测数值（最小矩阵 `M* = [[2,1],[0,2]]`，`p=0`）

这是报告第 6 节的判别矩阵，`T = 2+1+0+2 = 5`，`K = τ/5 = 1.256637061436`：

| 组 `i` | `value = r_i`（含对角线） | 角度区间 | 跨度 `S_i` | 其中自环 `2·K` | 其中非对角行项 |
|---|---:|---|---:|---:|---:|
| 0 | 3 = `2 + 1` | `[0, 3.769911184308]` | 3.769911184308 = `3K` | 2.513274122872（`M00=2` 的单楔） | 1.256637061436（`M01=1`） |
| 1 | 2 = `0 + 2` | `[3.769911184308, 6.283185307180]` | 2.513274122872 = `2K` | 2.513274122872（`M11=2` 的单楔） | 0（`M10=0`，仅零宽端点） |

探针的三条台账断言全部 `OK`（转录 `analysis/self-loop-check.out.txt` Probe 1）：

- 组台账：`groups[i].value === rowSum_i` 且 `span_i ≈ K·rowSum_i`；
- 弦楔台账（按**端点对象去重**后累加，自环的 source/target 同对象只能算一次）：每组弦楔宽度和 `==` 组跨度（G0 = 3.7699…，G1 = 2.5133…）；
- 周长台账：`Σ span = 6.283185307180 = τ`。

旁证：官方四城市测试矩阵（`test/chord-test.js:7-12`）`T = 100000`，`K = τ/100000`；其组 0 自环 `M00 = 11975` 的楔宽 `11975·K = 0.7524114…`，与快照 `test/chord-test.js:29-30` 的自环角度 `[0, 0.7524114]` 逐位一致。

---

## 3. source / target 的归属规则

默认模式下「归属」要分三层理解，它们回答的是不同问题：

### 3.1 角度归属：由「哪个外层组扫描到该单元格」决定

端点对象 `{index, startAngle, endAngle, value}` 一旦在累加器 `x` 推进时创建，其 `index` 就是当前外层组 `i`，角度就是当时 `x` 所在区间。对单元格 `M[i][j]`：

- 外层组 `i`、子组下标 `j` 满足 `i < j` 时，写入槽 `chords[i*n+j]` 的 **`source`**（`src/chord.js:79-82`），楔宽 `M[i][j]·K`；
- 满足 `i > j` 时，写入同一无序对槽 `chords[j*n+i]` 的 **`target`**（`src/chord.js:82-84`），楔宽 `M[i][j]·K`——注意此处推进 `x` 用的是**当前外层组行里的 `M[i][j]`**；
- `i === j` 时走 `else` 分支写 `target`，随即 `chord.source = chord.target`（`src/chord.js:84-85`）。

所以组 `i` 的整段角跨度恰好消费第 `i` 行的全部单元格（每个单元格在自己的外层组扫描中推进一次 `x`）；配对方向 `M[j][i]` 的楔位于组 `j` 的扫描中。**source/target 引用之后可能交换，但端点对象上的 `index` 与角度永不改变。**

### 3.2 角色归属：两端齐备后按权重排序交换

每条跨组弦在两次子组扫描中先后拿到两个端点；每次写入后都执行（`src/chord.js:87-91`）：

```js
if (chord.source && chord.target && chord.source.value < chord.target.value) {
  const source = chord.source;
  chord.source = chord.target;
  chord.target = source;
}
```

即默认无向模式保证最终 **`chord.source.value ≥ chord.target.value`**（严格小于才交换；相等保持索引序）。这是一种**展示角色约定**（服务于 `ribbon` 的绘制方向与 `sortChords` 的 `source.value + target.value` 比较器，`src/chord.js:9-14, 118`），**不是矩阵方向语义**。

自环两端是同一对象、值相等，条件 `d < d` 为假，因此自环永远保持 `source === target`，不发生交换。

### 3.3 非对称 + 零值时的归属反转（最小镜像例子）

取 `M1 = [[2,0],[1,2]]`：与 `M*` 同构，但跨组流量的非零方向是 `M[1][0]=1`（高索引组 → 低索引组），而 `M[0][1]=0`。探针实测（Probe 2）：

```
key=0-1 alias=false
  source: i=1 v=1 ang=[2.513274122872, 3.769911184308] width=1.256637061436   ← 交换后的非零端
  target: i=0 v=0 ang=[2.513274122872, 2.513274122872] width=0                ← 零宽端
groups:
  G0: v=2 ang=[0, 2.513274122872]   （行和 2+0；自环 M00=2 占满）
  G1: v=3 ang=[2.513274122872, 6.283185307180] （行和 1+2）
```

过程：组 0 先扫描到 `j=1`，用 `M[0][1]=0` 在 `x=2K` 处建了一个零宽 `source`；组 1 扫描到 `j=0` 时用 `M[1][0]=1` 建 `target` 楔 `[2K,3K]`；此时 `0 < 1` 成立，交换引用——最终 `source` 落在组 1 的非零楔上，`target` 落在组 0 的零宽点上。

**契约推论**：在默认 `chord()` 下，不能从 `chord.source.index` / `chord.target.index` 反推矩阵的行→列方向；要获得字面方向语义必须使用 `chordDirected()`（见 5.4）。

---

## 4. 最终弦集合的精确契约

### 4.1 键集合与基数

弦槽的创建条件是组内过滤（`src/chord.js:75`）：

```js
range(0, n).filter(j => matrix[i * n + j] || matrix[j * n + i])
```

对无序对 `{i,j}`（`i ≤ j`），这个条件等价于 `M[i][j]` 与 `M[j][i]` 至少一个为真值；对对角线 `i=j` 就是 `M[i][i]` 为真值。矩阵在 `src/chord.js:42-44` 已被 `Float64Array.from` 数值化。因此输出弦集合满足：

\[
\mathcal C(M)=\bigl\{\,\{i,j\}: 0\le i\le j<n,\; M_{ij}\ne0\ \text{或}\ M_{ji}\ne0\,\bigr\},
\]

- 每条**非零对角线** ⇒ 恰好 1 条自环弦，且 `chord.source === chord.target`（同一端点对象），其角度区间是组 `i` 内宽度 `K·M[i][i]` 的那个楔；
- 每个**非零非对角无序对** ⇒ 恰好 1 条跨组弦；即使一个方向为 `0`，只要另一方向非零，弦仍在，零方向对应一个 `startAngle === endAngle`、`value === 0` 的端点对象；
- **双向全零的无序对（含值为 0 的对角线）⇒ 不产生弦、不产生楔**。

探针断言（`checkChordLedger`）对 `M*`、`M1`、`MZ` 三个矩阵全部验证了键集合的精确相等。例如零对角线对照 `MZ = [[0,1],[1,0]]`（Probe 3）：`chords.length === 1`，唯一弦是 `0-1`，两端各为 `π` 宽的对称楔，**没有** `0-0`/`1-1` 自环弦。

### 4.2 顺序与挂载属性

- 未设 `sortChords` 时，`Object.values` 按数组槽位升序产出，即大致按 `min*n+max` 升序；`M*` 的实际顺序为 `[0-0(slot 0), 0-1(slot 1), 1-1(slot 3)]`（slot 2 是永不使用的 `1*n+0`）。
- 返回值是普通数组，但带 `chords.groups = groups`（`src/chord.js:101`）；设了 `sortChords` 时返回 `chords.sort(...)`，`.groups` 属性保留在同一数组上。

### 4.3 渲染层证据：自环为什么不是跨组带状路径

对 `M*` 用 `ribbon().radius(100)`（`padAngle=0`）取路径串（Probe 6，完整值见转录）：

- 自环 `0-0`：

  ```text
  M6.12e-15,-100 A100,100,0,0,1,58.7785,80.9017 Q0,0,6.12e-15,-100 Z
  ```

  结构 = `moveTo` 弧起点 → 一条外弧 `A` 扫过自环楔（角度经 `ribbon.js:51-52` 减 `π/2`：原始 `[0, 2K]` → 屏幕角 `[-π/2, 0.9425]`）→ **一条** `Q0,0,…` 以圆心为控制点回到弧起点 → `Z`。因为 `source===target`，`ribbon.js:68` 的 `sa0 !== ta0 || sa1 !== ta1` 为假，**第 69-78 行的跨端连接段与第二条弧整体被跳过**。

- 跨组弦 `0-1`（含零宽 target）：

  ```text
  M58.7785,80.9017 A100,100,0,0,1,-58.7785,80.9017
  Q0,0,-58.7785,80.9017 Q0,0,58.7785,80.9017 Z
  ```

  含源端外弧、连接到 target 点的二次曲线（零宽端使 target 弧退化为同一点，d3-path 不输出零长 `A`）与闭合曲线。

因此自环在视觉上是**贴在本组圆环段上、向圆心方向收束的封闭扇区/透镜形带**；它的两个附着端重合于同一段圆弧，不存在从组 `i` 跨到组 `j≠i` 的带状路径。注意它仍然是一条真实的 chord、也仍然由 `ribbon()` 画出——「不产生跨组带状路径」不等于「不产生弦/不产生图形」。

---

## 5. 与零值、非对称流量共存时的契约边界

下表每一行都有探针或代码位置支撑；「契约」指当前实现（及既有 8 个测试锁定的快照）实际承诺的可观测行为。

| 情形 | 组总量 / 角跨度 | 弦集合 | source/target 归属 | ribbon 行为 |
|---|---|---|---|---|
| 对角线 `M[i][i] > 0` | 行和含 `d_i` 一次；`S_i=K·r_i`，自环楔宽 `K·d_i` | 1 条自环弦，`source===target` 同对象 | 角色重合，无交换 | 单外弧 + 过圆心 Q 闭合的扇区带（Probe 6） |
| 对角线 `M[i][i] = 0` | 无贡献；该子组被过滤（`:75`） | **无自环弦**（`MZ` 实测 length=1） | — | — |
| 单向非零 `M[i][j]>0, M[j][i]=0`（`i<j`） | 两个行和各只含本方向单元格；`T` 含该值一次 | 仍 1 条跨组弦；零方向是零宽端点对象 | 交换规则按值决定：非零端最终为 `source`；若非零项初值在 target 侧则发生交换（`M1` 实测） | 退化但合法的带；`ribbon.padAngle>0` 时零宽端被折叠为中点（`ribbon.js:60-63`），不抛错 |
| 双向非对称 `a≠b` | 两个单元格分别以 `K·a`、`K·b` 落在各自组扫描中 | 1 条弦，两端楔宽不同 | 最终 `source.value=max(a,b)` 所在端点；`a=b` 时不交换 | 正常带状 |
| 全零矩阵 `[[0,0],[0,0]]` | `T=0` → `K=τ/0=Infinity`（`:52`），但过滤后无子组、无 `value·K` 乘法执行；`x` 恒 0；两组均 `{value:0,start:0,end:0}`；**实测无 NaN**（Probe 4） | `chords=[]`，仍带 `.groups` | — | 无弦可渲染 |
| `padAngle·n ≥ τ` | `max(0,τ-pn)=0` → 布局 `K=0`，`:53` 回退 `dx=τ/n`；数据楔全零宽，各组为等距槽 | 弦仍按过滤条件生成，端点角度都等于组起点 | 交换仍用**原始 value** 比较（未乘 K） | 所有端楔折叠 |
| `chordDirected()`（`directed=true`） | `groupSums[i]=Σ_j M[i][j] + Σ_j M[j][i]`（`:49`），**对角线计两次**；`K_d=A/(2T)` | 每个非零单元格一条**有向**弦（槽 `i*n+j`）；自环 1 条但有**两个不同端点对象**，同组内相邻两楔各宽 `K_d·d_i`（Probe 5） | `source`=行出边、`target`=列入边，**无值交换** | 自环呈同组上两个相邻附着段的带，路径不再走 `:68` 的全等短路 |
| `chordTranspose()`（`transpose=true`） | 对角线转置不变，跨度口径不变 | 键集合不变 | 非对称方向的端点归属随矩阵转置整体翻转（`:42-44`） | 同默认模式 |

### 5.1 可以依赖的契约

- `groups[i].value` 在默认模式下**严格等于输入第 `i` 行之和**（整数矩阵下 `===` 成立）；`groups[i].endAngle-startAngle` 与该值成同一比例 `K`，且 `Σ span = τ − padAngle·n`。
- 弦键集合等于非零无序对集合；自环弦满足 `source === target`、`source.index === i`、`source.value === M[i][i]`、楔宽 `≈ K·M[i][i]`。
- 每组内「属于该组的**去重**端点楔宽之和」等于该组跨度——这是跨台账一致性的可计算不变量（探针 `wedgeLedger`）。
- 默认模式最终 `chord.source.value ≥ chord.target.value`；数组带 `.groups`；默认顺序为槽位升序。

### 5.2 不能依赖 / 容易踩穿的边界

1. **不能用默认 `chord()` 的 source/target 推断方向**：交换是按权重的展示排序，方向信息只在 `chordDirected()` 下是字面的。
2. **零项不等于无痕迹**：配对方向非零时，零方向仍生成零宽端点、参与交换并出现在弦对象里；做「只保留 `value>0` 端点」的后处理会得到 `startAngle===endAngle` 的合法对象，而不是缺端。
3. **累加弦楔时必须对端点对象去重**：自环的 `source` 与 `target` 是同一引用，直接对两端宽度求和会把自环宽度算两次，导致「弦楔总和 ≈ 2× 组跨度」的假故障。
4. **两个 `padAngle` 分属布局与渲染两层**；渲染层 pad 会把小楔/零楔折叠成点，此时路径几何不再忠实反映角度区间宽度，但 `chords` 数据不变。
5. **输入域隐含非负有限数**：负数会使 `K` 为负、角度反向且交换/排序语义改变；`NaN` 经 `Float64Array` 与乘法可能扩散为 `NaN` 角度；这些不在当前测试与探针的契约保护内。
6. **全零矩阵是隐式边界行为**：当前靠「全零被过滤、`Infinity` 缩放从未被使用」才得到全 0 组且无 NaN；`K=Infinity` 这个中间值本身是脆弱的（见第 7 节建议 4）。
7. **`chordDirected` 的自环不是默认自环**：它把同一对角单元格拆成组内入/出两个相邻楔、两个端点对象，组总量中对角线计两次但缩放分母也变为 `2T`，自环总角 footprint 仍为 `A·d_i/T`（两段各 `A·d_i/(2T)`）——移植自环假设时务必先确认模式。

---

## 6. 最小判别例子：一个矩阵，两个独立校验面

### 6.1 推荐最小矩阵

```js
const M* = [[2, 1],
            [0, 2]];
const chords = chord()(M*);
```

选它的理由：

- `n=2` 是能同时容纳「对角线自环 + 非对角无序对」的最小维度；`n=1` 无法出现跨组弦与零/非对称组合。
- 一个矩阵同时具备三种成分：**两条非零自环**（`M00=2, M11=2`）、**非对称跨组流量**（`M01=1` vs `M10=0`，其中一个方向恰为零）。
- 所有权重都是 `T=5` 的整数约数，所有角度都是 `τ/5` 的整数倍，断言可用宽松 delta 且读数无歧义。

对它存在两个**互相独立**的校验面：

- **面 G（组台账）**：`chords.groups` 的 `value` 与角跨度是否符合行和含对角线的公式（第 2 节）。
- **面 C（弦台账）**：`chords` 的键集合、自环别名、source/target 归属与零宽端点是否符合第 3–4 节契约。
- 外加 **面 X（一致性）**：去重弦楔之和是否等于组跨度。

### 6.2 两种错误各被哪个面抓住（探针实测的 Mutant 对照）

探针在同一 `M*` 上构造了两个「合理但错误」的变异实现/后处理，结果转录于 `analysis/self-loop-check.out.txt` 的 “Discriminator on M*”：

| 观察对象 | 面 G：组总量/跨度 | 面 C：弦集合/归属 | 面 X：楔-跨度一致 |
|---|---|---|---|
| **参考实现**（本仓库 `src/chord.js`） | ✅ PASS：G0 `v=3 span=3.769911184308`；G1 `v=2 span=2.513274122872` | ✅ PASS：keys `[0-0,0-1,1-1]`；两条自环 `source===target`；跨组弦 `source=(G0,v1)`、`target=(G1,v0)` | ✅ PASS：`[3.7699, 2.5133]` |
| **Mutant A：组总量正确但弦错误**——`groups` 原样（行和含自环），但弦枚举跳过 `i===j`，从输出中滤掉 `source===target` 的自环弦 | ✅ PASS（groups 未动，G0/G1 数值全对） | ❌ FAIL：keys 只剩 `[0-1]`，期望 `[0-0,0-1,1-1]`；两条自环弦 MISSING | ❌ 若按返回弦重算台账也会失配（自环楔消失） |
| **Mutant B：弦正确但角跨度错误**——弦数组原样（集合/别名/交换/角度全对），但把 `groups` 跨度改按**非对角行和** `r_i − M[i][i]` 重算 | ❌ FAIL：坏跨度 `[1.256637061436 (=K·1), 0 (=K·0)]`，正确应为 `[3.769911184308 (=K·3), 2.513274122872 (=K·2)]`；`value` 也变成 `[1,0]` | ✅ PASS（3 条弦与全部端点未改） | ❌ FAIL：弦楔台账 `[3.7699, 2.5133]` 与声明跨度 `[1.2566, 0]` 对不上 |

判别含义：

- **只校验 `groups`（总量、圆弧长度、配色分组）的测试或下游对接，会被 Mutant A 骗过**——组总量完全正确，但自环弦整体丢失，图上不会有两条自环扇区带。
- **只校验 `chords`（弦数量、端点索引/值、`source/target` 关系）的测试，会被 Mutant B 骗过**——弦集合与归属全对，但组环段长度把自环权重排除在外，弦楔会溢出/错位到组边界之外。
- 因此自环契约的最小回归测试必须**同时**断言 G、C、X 三个面；`analysis/self-loop-check.mjs` 已经把这套断言写成可执行规格（`verifyReference` + Discriminator 段，结尾 `ALL ASSERTIONS PASSED`）。

### 6.3 两个配套最小对照

- **方向归属探针 `M1 = [[2,0],[1,2]]`**：与 `M*` 仅交换跨组方向的位置，专门锁定第 3.3 节的交换行为——断言跨组弦 `source.value===1 && source.index===1`、`target.value===0 && target.index===0`。若有人把归属改成「永远低索引为 source」，此例立即失败，而组台账依然正确（再次说明 G 不能替代 C）。
- **零自环对照 `MZ = [[0,1],[1,0]]`**：锁定「零对角线不产生自环弦」与对称双向的标准形态（1 条弦、两端各 `π`）。

---

## 7. 对现有实现的兼容性建议

以下建议按「不改行为即可落地」到「需要大版本评估」排序；本报告只做分析，未修改 `src/` 任何代码。

1. **把探针沉淀为正式回归测试（零风险，建议优先）**。新增 `test/self-loop-test.js`（vitest 配置 `test/include` 为 `test/**/*-test.js`，且 `d3-chord` alias 到 `src/index.js`），用 `M*`、`M1`、`MZ` 三组矩阵断言：组台账公式、弦键集合、自环 `source===target`、`M1` 的交换归属、`MZ` 的零自环缺失。断言可直接复用 `analysis/self-loop-check.mjs` 中的 `checkGroupLedger/checkChordLedger/checkConsistency`。这样未来任何重构（含第 2 条的改动）都有 G/C/X 三面护栏；现有 `test/chord-test.js` 的快照数值（含 4 条官方自环）继续作为全量角度回归。
2. **任何自环语义调整都必须在共享累加器层面三处同改**。若未来要支持「剔除自环」「自环单独轨道」「自环角度策略」等能力，改动点必须同时覆盖：`groupSums` 口径（`src/chord.js:47-51`）、缩放分母 `T` 与 `K`（`:52`）、子组楔推进与弦挂载（`:64-72` 有向分支 / `:77-92` 无向分支）。**禁止**只在输出后过滤弦或只重算 `groups`——第 6.2 节的 Mutant A/B 正是这两类断裂的最小复现。更稳妥的工程形态是在矩阵归一化边界引入显式选项（如 `chord.includeSelfLoops(true|false)` 或自环权重变换），让「对角线是否计入总量」与「是否生成自环弦」由同一个归一化后的矩阵驱动，而不是在布局内部特殊分支。
3. **保持默认模式自环的引用别名，或让 ribbon 显式识别自环**。`src/ribbon.js:68` 的连接段短路依赖 `sa0===ta0 && sa1===ta1`；当前默认模式靠 `source===target` 满足它。若未来把默认自环改成两个独立端点对象（向 `chordDirected` 的形态靠拢），ribbon 会画出跨端连接段，视觉路径改变，属于可观测的 breaking change，应走 major 版本并在迁移说明中给出旧路径。兼容的折中是在 `ribbon()` 中显式判断 `d.source === d.target`（或两端 `index/startAngle/endAngle` 全等）并强制走单弧闭合路径，使数据模型演进时渲染不变。
4. **显式处理 `T === 0`（全零矩阵）**。当前 `K = A/0 = Infinity`（`src/chord.js:52`），仅因全零项被 `:75` 过滤、没有任何 `value*K` 执行才未产生 NaN。建议在缩放前分支：`T === 0` 时令数据比例为 `0`、`dx = τ/n`（各组等角空槽）或直接返回全 0 groups 与空 chords，并补一个全零矩阵测试锁定「无 NaN、无弦、`.groups` 存在」。这是把隐式侥幸变成显式契约的小改动，不影响任何非零输入的既有数值。
5. **在文档/类型注释中写明契约边界**：矩阵假定非负有限数；零单元格的三种结局（全零对无弦、单向零产生零宽端点、零对角线无自环）；默认 `chord()` 的 source/target 是按值排序的展示角色、方向语义用 `chordDirected()`；`chord.padAngle` 与 `ribbon.padAngle` 的层级区别。这些都是本次分析中最容易被下游误用的点。
6. **排序与自环的交互保持现有语义并加测试**。`sortGroups` 只重排组遍历顺序（角度随连续累加重排，总量不变）；`sortSubgroups` 只重排组内楔的顺序（改变各楔在组内的排列与绝对起点，不改变组跨度）；`sortChords` 只在最终数组排序、完全不影响角度。若新增针对对角线的排序键，注意 `:75` 的过滤用的是 `||` 真值判定，不要让排序包装器改变过滤结果。
7. **打包路径无需特殊处理**。本次已验证 `node analysis/self-loop-check.mjs` 直接 import `src/chord.js`（仅依赖 `src/math.js`）与 `npm run prepublishOnly` 产出的 `dist/d3-chord.mjs`（经 `src/index.js` 引入 ribbon → d3-path）对 `M*` 输出一致（3 条弦、groups 值 `3,2`、自环别名 `true`、跨组角色 `(G0,v1)/(G1,v0)`）。ESM 源码、vitest alias、Rollup 产物三条路径行为等价；后续若加测试，vitest 与原生 Node 两套运行时应都能复跑本报告的探针。

---

## 8. 可回查结论清单

每条结论给出代码依据与复核方式；探针脚本对带 ✅ 的结论有自动断言（运行 `node analysis/self-loop-check.mjs`，末尾打印 `ALL ASSERTIONS PASSED`）。

| # | 结论（自环对组跨度与弦集合的影响） | 代码依据 | 回查方式 |
|---|---|---|---|
| C1 | 默认模式下组 `i` 的 `value` 等于矩阵第 `i` 行之和，对角线 `M[i][i]` 计入且仅计一次 | `src/chord.js:47-51`（`directed=false` 时第二项为 0）；落盘 `:93` | 探针 `checkGroupLedger` 对 `M*`/`M1`/`MZ` 断言 `g.value===rowSum` ✅；官方矩阵 `test/chord-test.js:21-26` |
| C2 | 组角跨度 `S_i = K·rowSum_i`，`K=(τ−padAngle·n)/ΣM`；自环贡献 `K·M[i][i]`，并经分母全局缩放所有组 | `src/chord.js:52`；楔推进 `:85` | Probe 1 数值：`K=τ/5`，G0 span `3K=3.769911184308`、自环楔 `2K=2.513274122872` ✅；`analysis/self-loop-check.out.txt` Probe 1 |
| C3 | 所有组数据跨度之和为 `τ−padAngle·n`，加 `n·padAngle` 组隙后恰为 `τ`；组 `endAngle` 不含本组尾隙 | `src/chord.js:53,93,95` | 探针 `sum(spans)=6.283185307180`（pad=0）✅；pad 快照 `test/chord-test.js:67-72`（末组 `τ−0.05`） |
| C4 | 每条非零对角线恰好产生一条弦，且该弦 `source === target`（同一端点对象），角度区间就是组内自环楔 | `src/chord.js:84-85`；槽位 `chords[i*n+i]` | Probe 1/2 打印 `alias=true` 并断言引用、index、value、宽度 ✅；官方快照中 4 条自环的 source/target 角度完全相同（`test/chord-test.js:28-31,40-43,50-52,56-58`） |
| C5 | 自环不参与 source/target 值交换（两端同值，严格 `<` 为假） | `src/chord.js:87-91` | 探针断言自环 `source===target` 且值相等 ✅ |
| C6 | 弦集合基数 = 非零无序对 `{i,j}`（`i≤j`）数量；零对角线/双向零对不产生弦；单向非零对仍产生带零宽端点的弦 | 过滤条件 `src/chord.js:75`；定型 `:100` | `M*`→3 条 `[0-0,0-1,1-1]` ✅；`MZ`→1 条且无自环 ✅；`M1` 跨组弦含 `width=0` 端点 ✅ |
| C7 | 默认模式跨组弦的最终 source/target 角色按两端 value 大小交换，`source.value≥target.value`；角色不等于矩阵方向 | `src/chord.js:87-91` | `M1=[[2,0],[1,2]]` 断言交换后 `source=(i=1,v=1)`、`target=(i=0,v=0)` ✅ |
| C8 | 组跨度与组内去重弦楔宽度和恒等（共享累加器 `x`）；校验弦楔必须对 source/target 对象去重，否则自环双算 | 同一 `x` 推进：`src/chord.js:64-72,77-92`；group 落盘 `:93` | 探针 `wedgeLedger` + `checkConsistency` 三个矩阵全 OK ✅；Mutant B 演示破坏后立即 FAIL |
| C9 | 自环在 ribbon 中渲染为单外弧 + 过圆心二次闭合的扇区带，不画跨端连接段、不连接不同组 | `src/ribbon.js:66-80`，短路条件 `:68` | Probe 6 路径串：`0-0`/`1-1` 各只有一条 `A` 与一条闭合 `Q`，无第二弧 ✅ |
| C10 | `chordDirected()` 下对角线在行和/列和中各计一次（组总量口径含双份）、分母 `2T`，自环弦有两个不同端点对象与相邻两楔，source/target 为字面方向且不交换 | `src/chord.js:24-26,49,61-73` | Probe 5 实测：`M*` 两组 `value=5`、`K_d=τ/10`；`0-0` 两端点 `[0,1.2566]`/`[1.2566,2.5133]` 且 `source!==target` ✅ |
| C11 | 全零矩阵不产生 NaN 角度但缩放中间值为 `Infinity`、各组为零角；属当前隐式边界 | `src/chord.js:52-53,75` | Probe 4 实测 `chord count=0`、两组全 0、`any NaN: false` ✅ |
| C12 | `M*=[[2,1],[0,2]]` 能独立区分两类错误：滤自环的 Mutant A 过组台账/挂弦台账；剔对角线跨度的 Mutant B 过弦台账/挂组台账与一致性 | 本报告第 6 节；探针 Discriminator 段 | `node analysis/self-loop-check.mjs` 末尾两组断言均按预期 `PASS/FAIL` 且脚本退出码 0 ✅ |
| C13 | `src/` 直连、vitest alias、Rollup dist 产物三条执行路径对自环行为等价；既有 8 个测试与 lint 在新增分析脚本后仍全绿 | `vitest.config.js:4`；`rollup.config.js:24-25` | `npx vitest run`（8 passed）、`npm run lint`（exit 0）、`npm run prepublishOnly`（构建成功）、dist 一次性核对输出一致 |

---

## 附录 A：复现实验的文件清单

- `chord-self-loop.md` — 本报告。
- `analysis/self-loop-check.mjs` — 可执行契约探针（无第三方运行时依赖，仅 import `../src/chord.js`；ribbon 部分经已安装的 `d3-path`）。
- `analysis/self-loop-check.out.txt` — 最近一次完整运行转录（含 Probe 1–6 与 Discriminator 全部数值）。

复现步骤（项目根目录）：

```bash
npm install                 # 已在本环境执行过，安装 140 个包
node analysis/self-loop-check.mjs          # 自环契约断言，期望最后一行 ALL ASSERTIONS PASSED
npx vitest run                             # 既有测试，期望 8 passed
npm run lint                               # 期望 exit 0
npm run prepublishOnly                     # 可选：构建 dist/（dist/ 已在 .gitignore）
```

## 附录 B：关键代码索引

| 关注点 | 位置 |
|---|---|
| 默认 / 转置 / 有向三个工厂 | `src/chord.js:16-26` |
| 矩阵数值化与转置拷贝 | `src/chord.js:42-44` |
| 组总量、总 T、比例 K、组隙 dx | `src/chord.js:47-53` |
| 有向子组下标（负下标=入边）与端点挂载 | `src/chord.js:61-73` |
| 无向子组过滤（零值/非零判定） | `src/chord.js:75` |
| source/target 写入、自环别名、权重交换 | `src/chord.js:79-91` |
| groups 落盘与组后间隙 | `src/chord.js:93,95` |
| 弦集合定型、`.groups`、排序 | `src/chord.js:100-102` |
| ribbon 角度内缩/零楔折叠 | `src/ribbon.js:48,59-64` |
| ribbon 外弧、跨端连接短路、闭合 | `src/ribbon.js:66-80` |
| 官方矩阵与自环角度快照 | `test/chord-test.js:7-60` |
| padAngle 快照 | `test/chord-test.js:62-106` |
