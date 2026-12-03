# KeepTrack 星表

使用方式见[快速启动指南](QUICKSTART.md)。网页从内置目录读取卫星。更新本地目录时，运行构建脚本并通过 -Catalog 指定新的 KeepTrack JSON 文件。

## KeepTrack JSON

构建时可使用 jingdun-dashboard-felix/public/catalog.json 或 jingdun-ssa-dashboard/public/tle/tle.json。文件顶层为数组，每条记录包含 tle1、tle2，可选 name、type、status。也支持 TLE_LINE1、TLE_LINE2、OBJECT_NAME、OBJECT_TYPE、OPS_STATUS_CODE 字段名。

场景、目录及 Inspector 使用同一目标颜色。与原目录 NORAD 编号相同的目标沿用原目标颜色，其余使用原主题 Other 轨道族的颜色。目标类型可以在 Inspector 中查看。

## 目录范围

All orbits 收录所有成功解析且可初始化的 TLE，按 NORAD 编号去重。同一编号保留最后一条有效记录。低轨筛选采用平均远地点高度大于 0 且不超过 2,000 km，地球同步筛选采用轨道周期与恒星日相差不超过 2%，极轨及近极轨筛选采用轨道倾角 80° 至 100°。筛选只作用于目录列表。切换数据源失败时保留上一批。

面板总数是已导入的唯一目标数。页面用 SGP4 按仿真时间计算位置，以一秒为时间分辨率。某颗卫星在选定时刻无法传播时会隐藏其标记。旧根数跨越较长时间传播时位置误差会增大，可导入更新的根数或回看历元附近的时间。
