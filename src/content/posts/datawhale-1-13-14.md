---
title: "datawhale 1-13 & 1-14 认识 Agent & 造你的第一个 Agent"
pubDatetime: 2026-12-03T23:11:00+08:00
draft: false
featured: false
tags:
  - "笔记"
  - "GPU"
  - "Agent"
description: "Hello GPU 1-13 & 1-14 核心要点补充：广义 Agent 与 LLM Agent 区分、规则代码防死循环细节与硬件根因。"
---

原文链接：[1-13 认识 Agent](https://datawhalechina.github.io/hello-gpu/novice/meet-agent/) ｜ [1-14 造你的第一个 Agent](https://datawhalechina.github.io/hello-gpu/novice/first-agent/)

## Agent 的概念边界

教程把几行 `if / elif` 也称为 Agent，采用的是计算机科学的广义定义——关键在于**是否有“读取环境反馈 → 动态决策”的闭环**，而不是里面有没有大模型。

| **类型** | **决策模块** | **核心差异** |
| --- | --- | --- |
| **普通自动化程序** | 无（预设固定流程） | 不看中间结果，按固定脚本顺序跑完 |
| **规则 Agent** | 写死的 `if / elif` 规则 | 有反馈闭环，但只能处理写进规则里的瓶颈 |
| **LLM Agent（AI Agent）** | 大语言模型 | 外层 ReAct 循环与工具接口不变，仅把决策模块换成 LLM，可处理规则外报错 |

---

## 规则代码
```python
while True:
    run_kernel(block=block, stride=stride)
    timing = measure(block=block, stride=stride)
    memory = inspect_memory(block=block, stride=stride)

    if memory["transactions"] > memory["ideal"] and stride > 1:
        stride = 1
    elif block % 32 != 0:
        block = (block + 31) // 32 * 32
    else:
        break
finish(block=block, stride=stride)
```

* **`and stride > 1` 的作用（防死循环）**：若 `stride` 已经降到 `1`，但因其他原因导致 `transactions > ideal` 依然成立，不加该条件就会反复赋值 `stride = 1`、参数不变直到耗尽步数上限。
* **`(block + 31) // 32 * 32`**：整数向上取整到 32 的倍数（`block` 仅在非 32 倍数时触发，如 `48` → `64`、`100` → `128`）。
* **两类变量分工**：
  * **控制变量**（可直接改）：`block`、`stride`。
  * **观察变量**（只读指标）：`memory`（`transactions`、`ideal`、`efficiency`）、`timing`（`cycles`、`lane_utilization`）、`run_kernel`（`correct`、`wrong`、`out_of_bounds`）。

---

## 两条规则的硬件根因

* **改 `stride = 1`**：GPU 显存按 **128 字节** 整块搬运（32 个 `float`）。`stride > 1` 时同轮相邻线程访问地址分散，单次搬运带回大量无关数据，被迫拆成多次事务。
* **改 `block` 为 32 的倍数**：硬件固定将 **32 个线程** 打包成一个 `wave` 同步执行。非 32 倍数时，末尾 `wave` 会留出空闲 `lane` 全程空转。
* **停止条件**：两条规则均不触发，说明规则可覆盖的瓶颈已消除；若未触发停止且在多组参数间反复横跳，则靠步数上限强制终止。

---

## 模拟器与真卡的差距

* **计时噪声**：真卡周期数存在波动，不能单次比大小，必须预热后多次采样取中位数/均值。
* **搜索代价**：真卡受限于每次试参的**编译与运行时间**，而非模拟器的“15 步上限”。
* **参数耦合**：真实核函数参数（分块、向量化宽度、展开因子等）之间常互相耦合，简单 `if / elif` 难以独立解耦，往往需要结合搜索（如 `triton.autotune`）或性能模型剪枝。
