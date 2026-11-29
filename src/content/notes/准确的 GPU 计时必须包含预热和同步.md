---
stage: seedling
tags:
  - GPU
aliases: []
pubDatetime: 2026-11-29T02:34:16+08:00
---

标准顺序如下：
1. 预热：运行一次目标核函数。
2. 同步：等待预热计算完成。
3. 记录开始时间 `t0`。
4. 正式运行目标核函数。
5. 同步：等待正式计算完成。
6. 记录结束时间 `t1`，计算耗时 `t1 - t0`。

C++（HIP / CUDA）示例：
```cpp
add<<<grid, 32>>>(...);             // 1. 预热：空跑一次，不然会有初始开销
hipDeviceSynchronize();             // 2. 同步：等待预热完成，不然根本没记时

auto t0 = std::chrono::steady_clock::now(); // 3. 记录开始时间
add<<<grid, 32>>>(...);             // 4. 正式运行核函数
hipDeviceSynchronize();             // 5. 同步：等待 GPU 算完
auto t1 = std::chrono::steady_clock::now(); // 6. 记录结束时间
```