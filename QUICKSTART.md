# Orbitarium 轨道地图

## 本地完整版和静态版

双击 `Orbitarium.lnk` 可启动或打开本地完整版。常用端口为 8766。旧服务占用端口时，快捷方式会依次检查 8767 至 8769。它们使用同一个磁盘库，浏览器按地址分别保存设置。旧版 IndexedDB 中的导入需在原浏览器和原站点地址打开新版服务才能迁移。

在项目目录运行 `python -B scripts/online.py --open`，或在服务启动后打开 [本地地图](http://127.0.0.1:8766/)。主地图和同端口的 Inspector 共享磁盘数据库 `data/orbits.sqlite3`。首次启动从现有发布包和可用的本地旧数据初始化，以后刷新读取数据库。导入 ZIP、TLE、在线查询成功写入的数据可跨浏览器使用。切换活动包会切换对应的轨迹集合，TLE 按 NORAD 编号与历元合并。

双击 `dist/index.html` 即可离线使用本次导出的目录、星历、恒星表和纹理。线上版先用发布时的卫星和预览图启动，随后在后台检查轨道目录。基础 4K 纹理和恒星表随 HTML 到达，查看高清细节时才按设备能力读取 8K 纹理。在线版的程序和高清资源按内容生成固定地址，可跨次访问复用。右下角显示实际载入的卫星数量、来源和 UTC 时间。地点与显示偏好保存在当前浏览器和站点地址下。

空间站舱段保留各自的 NORAD 编号和原始根数历元。地图在已知对接时间之后，使用组合体已载入的最新有效根数统一计算位置、轨迹和地面过境，同时绘制一个空间站标记。选中任一舱段，Targets 详情中的 Orbit solution 会显示地图实际采用的编号、来源和历元。此规则适用于已登记的 ISS 和天宫固定舱段。

## 地图操作

- **Targets** 可按来源、轨道、对象种类或卫星用途（**Satellite purpose**）分组，支持搜名称、编号和种类。圆点控制卫星标记，轨迹按钮 **⌁** 控制单颗或整组轨道线是否常显，色块设置颜色。组开关应用于整组，之后可以逐颗调整。关闭常显后仍可悬停预览，移开即收起。单击选中目标，双击或点击 **Follow** 平滑跟随。右侧简介标题旁的箭头可以折叠和展开，选中的卫星、轨道与跟随状态都会保留。点击 **×** 或按 **Esc** 可以取消选择。Cislunar Eye 和地月轨道目标默认使用白色，手动指定的目标色和组色优先。开启大型分组后，轨道线陆续绘出。
- **Import** 位于本地版。可导入 ZIP、TLE 文件或文件夹，或在线更新。原生星历目标匹配到 TLE 后保留原生星历。JPL、SSCWeb、CelesTrak 等来源依赖对应服务，NEOCP 拟合还需要本机 helper。
- **Import → Online → Official mission ephemerides** 可立即检查官方任务产品。本地服务运行期间每小时检查一次，线上站点每两小时安排一次刷新。右侧轨道来源显示任务方公布时间、源文件修改时间、观测数据截止、产品覆盖起止、重建或预测终点及本地取回时间，均使用 UTC。源端未披露的字段显示 **Not reported**。同一历元优先采用重建或最终档案，再采用业务态和预测。每版实际取得的官方预测样本依 UTC 日分段留档，后续可以按目标导出并和重建轨迹比对。
- **Tonight** 使用 Observe 中的当前台站。日期按台站经度的地方平太阳时划分，从正午到次日正午，过境时刻统一标 UTC。默认条件为最低仰角 10°、太阳高度不高于 −6°、卫星至少部分受光。可搜索选中及常显目标、自选多颗卫星或整个目录。点一条记录可暂停到该时段的最高点，右侧全天图和下载的 PNG 以金色标出满足条件的轨迹段。
- **Introduction → All-sky coordinates** 可为台站全天图分别打开赤经／赤纬网和方位／高度网。过境图按最高点对应的 UTC 和站址投影恒星与赤道网，导出 2400 × 2400 PNG 时保留所选网格。
- **Settings → Display** 集中标记和标签。**Orbits & time** 调整轨道和时间轴，**Sky & map** 调整三维地图的星点、银河与地理图层，**Appearance** 调整卫星本体和光晕。拖动时间轴默认采用原速度的 1/4，按住 Shift 可再降至当前速度的 1/8。单击刻度直接跳转到对应时刻。
- **Observe** 设置经纬度、海拔和高度基准。输入地点名称后点击 **Save named site**，可在 **Saved sites** 中切换已保存的多个地点。
- **Introduction** 显示选中卫星相对于当前地点的方位角、高度角和斜距。三个 **Ground overlays** 开关分别显示即时可见圈和星下点、地面轨迹、轨道时间窗内的累计可见区域。**Local sky** 自动显示正在发生或未来 24 小时内的首次几何过境，**Download pass PNG** 可导出标有 UTC 时刻的全天图。[计算与图例](docs/ground-observations.md)
- 右下角展开 **Data sources & credits** 可查看数据包来源、选中目标的轨道产品和地图素材署名。
- 时间轴左右箭头分别倒放和正放，重复点击依次切换 2、4、8、16、32、64 倍。中央按钮回到当前时间并以 1 倍速播放，左右拖动直线时间轴可以暂停选时，中央指针指示当前时刻，默认显示前后合计 7 天。可在 **Settings** 将跨度改为 6 小时、1 天、7 天、30 天或 365 天，刻度会随之调整。
- 视角操作：左键或中键拖动旋转，Shift + 中键拖动平移，滚轮或 Ctrl + 中键拖动围绕当前旋转中心缩放。选择当前距 WGS84 参考椭球面低于 500 公里的卫星时，镜头平滑转为地心朝下。卫星升至 500 公里或更高、切换到高轨卫星或取消选择时，镜头平滑恢复原来的朝向。相机距地心达到 12 个地球半径后，鼠标落在地球圆面内时优先选中地球。圆面外的卫星仍可悬停或单击选中。远景中单击地球保持当前距离，双击球面可拉近；近景单击地表可选择观测点。

地图的各类轨道按同一连续时钟播放。TLE 由 SGP4 传播并转换到地心 ICRF，后台提前准备每 12 秒的位置和速度；星历目标直接读取原始分段样本，月心星历叠加月球状态。两者均用三次 Hermite 插值计算帧时刻的位置。TLE 区间内的直接传播校验超出 2 米时，会重估切向速度并复核，仍异常的目标回到直接传播。2 米是插值校验门限，实际轨道误差还取决于数据源及历元。轨道线按原始轨道采样，默认用实线表示过去、虚线表示未来。**Settings → Orbit line style** 可切换全实线或全虚线。**Orbit time window → Custom** 可分别设置过去和未来各 0–168 小时，轨迹会在有效星历边界截断。大量 TLE 卫星同时常显时，多圈轨迹按窗口内的分段显示；悬停或选中单颗卫星可查看它的完整窗口。

在 **Settings → Display → Display mode** 切换两种模式。首次打开使用 **Physical**。本体球整体亮度由该卫星接收到的太阳光决定，包括可见太阳面积和日心距离。从各个方向观察，受光相同时球面亮度一致。**Body size** 可调 0.1–100×，默认 1× 使用目录直径。相同光照下，拉远相机时球体缩小，已分辨表面的亮度保持稳定。投影小于一个像素时，画面按整个球的反射通量合成光点。进入本影时直接反射光消失。缺少目录尺寸时，物理视图沿用 3 米绘图假设。**Halo size** 可调 0–128×，以目录本体半径为单位。调大后光晕覆盖更多像素、总亮度增加；设为 0 仅显示本体。**Halo brightness** 单独控制光晕亮度，范围为 0–64×，默认 1×。设为 0 可关闭光晕。本体亮度只随卫星受光量变化。光晕设置在刷新后恢复。手动切到 **Marker** 可用固定标记查看所有有有效位置且未被天体遮挡的卫星。刷新恢复上次选择的模式。**Introduction → Visual magnitude calculator** 可输入直径、几何反照率、距离、相位角和受光比例估算 V 星等，或采用所选站点和目标的当前几何关系。优先采用目标尺寸和随站 NORAD 尺寸表，缺少直径时可手动输入。默认反照率为 0.20。姿态变化、太阳翼、镜面闪光及大气消光会影响实测亮度。

地图提供三个以地心为原点的参考系。**Earth inertial** 采用 ICRF 轴。**Earth–Moon rotating** 的 +X 指向当时的月球，**Sun–Earth rotating** 的 −X 指向当时的太阳。轨迹的每个点都使用该点时刻的参考系。月心星历先加上同一时刻的地心月球位置，再按选定的参考系显示，因此绕月器在地心惯性系中可以呈现一条随月球前进的曲线。选中卫星后，Introduction 的 **Orbit solution** 显示当前弧段的来源、解算类型和输入坐标中心。标为 **Extrapolated** 的弧段延伸到了原解的有效观测弧之外。

**Settings → Reference orbits** 可分别勾选 CSS（天宫）、ISS、地球静止参考环和月球绕地轨道。空间站沿用数据包中的轨道，月球采用包内地心星历，过去为实线、未来为虚线。静止参考环是地心半径 42,164 公里的理想赤道圆。滚轮缩小可依次看全参考环和月球轨道。更换数据包时保留勾选偏好，缺少的空间站标为不可用。

勾选 CSS 或 ISS 参考轨道后，视野内且未受遮挡的空间站会优先显示名称和当前位置圈。定位圈独立于卫星反光，在本影中仍可指示位置。Moon orbit 控制月球轨道线，月球名称与定位圈按下方地月缩放规则显示。静止参考环仅表示理想轨道。

名称自动避让。每个显示名称或已选中的目标都有同色定位圈；定位圈是地图标记。控制台可用 `Orbitarium.setSatelliteVisibility({showTleLabels: false})` 隐藏普通 TLE 名称，悬停、选中或启用参考轨道的目标仍可显示名称。

名称数量随窗口宽度调整，每 30 个 CSS 像素约留一个名额，总预算为 12–48 个。正在显示轨迹且位置在视野内的卫星始终显示名称和定位圈，不占普通名称名额。选中、悬停、参考目标和地月名称优先放置，剩余名额按知名度分配。同一 104 × 24 CSS 像素网格最多放一个普通名称，同名只标一次，跨网格的文字也会避让。优先顺序为空间站、空间望远镜和天文观测卫星、导航、通信、气象、其他。分类按任务和 NORAD 编号，同类目标使用相同优先级，同级按目标 ID 稳定排序。任务表来自 Jonathan C. McDowell 的 GCAT 两份标准载荷目录，新入网目标可按已知任务名称系列匹配。[GCAT 任务分类说明](https://planet4589.org/space/gcat/web/cat/pcols.html)

默认反光门槛为 0，处于本影的可见目标也能显示名称。控制台运行 `Orbitarium.setSatelliteVisibility({minLabelSignal: 0.06})` 可先过滤弱反光目标的普通名称，再按当前顺序排布；门槛范围为 0–1。运行 `Orbitarium.setSatelliteVisibility({maxLabels: 'auto', minLabelSignal: 0, labelSort: 'notability'})` 可恢复默认名称设置。`maxLabels` 也接受非负整数来指定普通名称上限，0 关闭普通名称，null 取消数量上限。排序还可选 `brightness`（亮度）或 `updated`（更新时间，缺少时取 TLE 历元）。

地球或月球的投影直径缩小到约 72 个 CSS 像素时，地图自动标出可见天体的名称。单击 **Earth** 或 **Moon** 可直接拉近并居中，月球视角会随月球移动。

可用 `Orbitarium.setSatelliteVisibility({haloSize: 4, haloBrightness: 1})` 调整卫星光晕，用 `Orbitarium.getSatelliteVisibility()` 查看当前设置。

白昼地表采用 NASA Blue Marble Next Generation 的 2004 年 9 月 MODIS 合成图，近景分辨率为 8192 × 4096。地图先加载 4096 × 2048 的预览，拉近到可分辨更多细节时，再按设备纹理能力加载高清图。[NASA 白昼影像](https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography-bathymetry/)

夜景采用 NASA Black Marble 2016 年 Suomi NPP VIIRS 灯光合成图，同样提供 8192 × 4096 近景。彩色图保留灯光色调，同版灰度灯光图限制自发光强度，避免把绘制在夜景底图中的雪地与海洋当作灯光。昼夜两图均按等经纬度投影对齐，太阳方向由当前星历计算。[NASA 夜间灯光影像](https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/)

三维地图的银河背景采用 NASA/Goddard Scientific Visualization Studio 的独立银河层，分辨率为 4096 × 2048。右侧全天图根据台站和时刻投影恒星，星点的大小与亮度取自星表星等。[NASA Deep Star Maps 2020](https://svs.gsfc.nasa.gov/4851/)

前景绘制 [ESA Hipparcos 主星表](https://vizier.cds.unistra.fr/viz-bin/VizieR?-source=I/239/hip_main) 中有坐标且 V < 8 的 41,054 颗恒星，每个 HIP 编号绘制一次。方向取 ICRS 星表坐标，有自行数据时推至 J2000.0。V 星等决定显示亮度，B−V 决定近似显示颜色，缺失色指数时使用中性色。这个亮星前景的极限星等为 8，没有补绘 NASA 前景的全部暗星。星点为屏幕空间的光斑，亮度经过显示压缩。

```js
Orbitarium.setSkyAppearance({starSize: 0.8, starBrightness: 1, milkyWayBrightness: 1});
Orbitarium.getSkyAppearance();
```

三个参数均为相对于默认显示的倍率，范围 0 至 4，默认 1。可单独将某一层的亮度设为 0 检查另一层。设置保存在当前浏览器，刷新后恢复。

过度外推的 TLE 有时会让 SGP4 返回数值有限但明显失真的位置。地图在 TEME 坐标中检查一秒位移。对地球束缚轨道，若位移推得的速度比当地逃逸速度高出 5% 以上，该时刻视为无有效位置，绘制轨迹时在无效采样处断开。通过此检查的轨道仍受原始数据精度和历元限制。

地球大气和气辉采用独立的晴空辐射传输模型。物理参数、可见谱线、定量查询示例及精度范围见[大气模型说明](docs/atmosphere.md)。

要把本机当前数据发布为静态地图，在项目目录运行以下两条命令。第一条将数据库中当前选用的轨道包及其导入数据写入快照，第二条生成网页和分组备用数据。GitHub Actions 从 main 自动部署，并每两小时检查 CelesTrak、每天读取 IAU SatChecker，更新同源 OMM 镜像。其他托管环境需一并发布 构建参数 `--hosted` 生成的 `index.html`、`assets/`、`fallback/` 和 `python scripts/refresh_public_elements.py dist` 生成的两个镜像文件。

```powershell
python scripts/export_library.py
node scripts/build_site.mjs --hosted --package data/exports/orbitarium.zip --config web/map/config.json
```

直接运行 `npm run build` 可用上游目录构建静态地图，`npm run pack` 仅生成 ZIP。输入和校验规则见[数据包说明](docs/orbit-package.md)。过境条件和亮度模型见[地面观测说明](docs/ground-observations.md)。

## 原有 Inspector 工作区

下面是独立 Inspector 页面的使用说明。运行 `npm run build:inspector` 后打开 `dist/inspector.html`。

打开 [dist/inspector.html](dist/inspector.html)。窄屏先打开 **Targets**。

左侧 **Targets** 按当前轨道的载入来源分为五组。**TLE catalogs** 包含 KeepTrack、CelesTrak 和本地 TLE。**JPL Horizons** 和 **NASA SSCWeb** 显示从对应服务载入的目标。本地 Inspector 和主地图从本机数据库读取已保存的轨迹，显示范围取决于数据覆盖。**MPC / NEOCP** 显示通过 **NEOCP lookup** 成功取得轨迹的候选体。**Cislunar Eye** 包含随程序提供或通过 **Fetch catalog** 更新的原生目录。在线查询匹配已有目标时，该条目移入相应来源组。Inspector 的 **Loaded from** 显示相同分组。

在 **Targets → TLE catalogs** 中可以使用以下操作。

- 点击分组左侧的圆形图标可显示或隐藏整组卫星。首次显示会切到 Earth 视图。
- 在原有搜索框中输入名称或 NORAD 编号，例如 ISS 的 25544。单击名称在 Inspector 查看卫星信息，双击名称跟随目标。行左侧的圆点单独控制该卫星的显示和隐藏。
- **Orbit filter** 可按低轨、地球同步、极轨或近极轨筛选目录。默认 **All orbits**，同一颗卫星可同时符合低轨和近极轨条件。
- 每页最多显示 50 条匹配结果，使用 **Next** 和 **Previous** 翻页。
- **Import folder** 读取所选文件夹及子目录中的 TLE，也可以用 **Import files** 多选文件。支持 `.tle`、`.2le`、`.3le`、TLE 文本 `.txt`，以及带两行 TLE 字段的 KeepTrack JSON。文件在浏览器本地解析。
- **Merge source** 选择 CelesTrak 的 Space stations、Starlink 等在线目录后自动合并；**Refresh source** 重新读取当前来源。每个 NORAD 编号保留最新 TLE 历元。面板显示新增、更新、较旧或同历元、无效记录的统计和首个错误原因。
- 在本地完整版导入及在线合并的轨道写入本机 SQLite，刷新后重新读取。原生目标有相同 NORAD 编号时，Inspector 的 **Matched TLE → View TLE orbit** 可查看这套 TLE 的来源、历元和轨迹；原生星历继续使用原有数据源。

## 在线载入地月与深空轨道

运行 `python -B scripts/online.py --open` 启动服务，在浏览器打开 `http://127.0.0.1:8766/inspector.html`，展开 **Targets → Online orbit data**。

- **Cislunar Eye → Fetch catalog** 检查上游最新发布版。发现新版本后，程序下载并校验整套目录、轨迹和时间轴，再载入页面。下次打开仍可使用取回的版本。**Published** 是上游发布时间，**checked** 是本次查询时间，两者均为 UTC。
- **JPL Horizons** 可输入目录内的航天器名称（如 `LRO`、`JWST`）或 Horizons 航天器编号（如 `-85`）。点 **Fetch** 后，程序向 JPL 查询当前页面时间窗内的位置与速度，载入当前会话并选中目标。Inspector 显示来源与取回时间。连接失败或所选窗口无覆盖时，查询框下方会显示原因，当前轨迹仍可查看。
- **NASA SSCWeb → List missions** 在线读取任务目录，列出覆盖当前页面时间窗的轨迹产品。选择 **ACE** 或 **ARTEMIS_P1** 等条目，点 **Fetch** 即可载入当前会话并查看 Inspector。名称带 **Predict** 的条目是预测产品。面板显示实际载入的 UTC 范围，轨迹在数据中断处断开。位置来自 SSCWeb，速度由相邻位置样本估算。
- 需要完全离线时，在构建命令中增加 `--offline --out build/offline/index.html`，然后打开生成的 HTML。在本地服务入口打开地图或 Inspector 后可以导入或在线更新。

## 重新构建

在项目目录打开 PowerShell 并运行以下命令。需要 Node.js、npm 和 Git。

```powershell
powershell -ExecutionPolicy Bypass -File .\integrate-leo.ps1
```

脚本在缺少 dist/data 时从本地 Git 的 origin/gh-pages 提取已发布的地月星历，并读取相邻 JingDun-KeepTrack 项目的星表快照。也可以用 -Catalog 指定其他 KeepTrack JSON 文件。KeepTrack 更新后重跑脚本即可刷新本地星表数据。

[星表格式、筛选和分类说明](docs/history/keeptrack-integration-guide.md)
