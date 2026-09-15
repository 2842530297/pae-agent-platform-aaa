# Profiling 样本探测报告（阶段 0）

生成时间：2026-09-03T07:57:37.175Z

## 样本组：C:\project\性能专项\Deepseek瓶颈分析\P-3.5K_1.5K-cc192

命中 rank 目录数：8

### dp0_pp0_tp0_dcp0_ep0_rank0_1678_20260825075348827_ascend_pt

- 并行配置：dp0 pp0 tp0 dcp0 ep0 rank0
- 行数：8817，解析 85ms，表头 46 列（映射 8，未映射：Device_id | Model ID | Task ID | OP State | Block Num | Mix Block Num | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=264，HcPost=264，Cast(GeScalar)=12，ArgMaxV2=0，ArgMax(子串全计)=0；未配对 pre=0，未配对 post=0
- 层窗数：264；窗耗时 µs：min=2448 max=8214 p50=5516
- HcPre 起点间隙 µs：p50=5548.3 p90=7184.5 p99=335817.3 max=470738.0
- 窗边界间隙(post结束→下窗pre) µs：p50=32.3 p90=41.8 p95=49.0 p99=329452.0 max=464401.8
- 最优 chunk 切分（cv=0.000，阈值=49.3µs）：各组窗口数：22,22,22,22,22,22,22,22,22,22,22,22
- Cast 落点：共 12（首窗前 1，窗内 0，末窗后 0）
- ArgMax 落点：共 0（首窗前 0，窗内 0，末窗后 0）
- 总耗时 Top10：MegaMoe(132次,643404µs)、SparseAttnSharedkv(132次,111799µs)、aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3(720次,106012µs)、HcPre(264次,90245µs)、aclnnTransposeBatchMatMul_TransposeBatchMatMul_TransposeBatchMatMul(132次,67209µs)、Compressor(168次,57184µs)、aclnnMatmul_MatMulV3Common_MatMulV3(132次,55078µs)、_compute_slot_mapping_kernel(72次,49828µs)、HcPost(264次,40563µs)、aclnnScatterNdUpdateV2_ScatterNdUpdateV2AiCore_ScatterNdUpdateV2(360次,31011µs)
- ratio 值域：aic_mac_ratio∈[0,0.889](7845/8817)，aic_scalar_ratio∈[0,0.981](7845/8817)，aic_mte1_ratio∈[0,0.758](7845/8817)，aic_mte2_ratio∈[0,0.967](7845/8817)，aic_fixpipe_ratio∈[0,0.949](7845/8817)，aiv_vec_ratio∈[0,0.874](7845/8817)，aiv_scalar_ratio∈[0,0.997](7845/8817)，aiv_mte2_ratio∈[0,0.925](7845/8817)，aiv_mte3_ratio∈[0,0.794](7845/8817)

### dp0_pp0_tp1_dcp0_ep1_rank1_1681_20260825075348825_ascend_pt

- 并行配置：dp0 pp0 tp1 dcp0 ep1 rank1
- 行数：8817，解析 85ms，表头 46 列（映射 8，未映射：Device_id | Model ID | Task ID | OP State | Block Num | Mix Block Num | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=264，HcPost=264，Cast(GeScalar)=12，ArgMaxV2=0，ArgMax(子串全计)=0；未配对 pre=0，未配对 post=0
- 层窗数：264；窗耗时 µs：min=2443 max=8232 p50=5521
- HcPre 起点间隙 µs：p50=5552.8 p90=7177.8 p99=335993.3 max=470826.0
- 窗边界间隙(post结束→下窗pre) µs：p50=32.0 p90=41.5 p95=49.0 p99=329625.3 max=464490.3
- 最优 chunk 切分（cv=0.000，阈值=49.5µs）：各组窗口数：22,22,22,22,22,22,22,22,22,22,22,22
- Cast 落点：共 12（首窗前 1，窗内 0，末窗后 0）
- ArgMax 落点：共 0（首窗前 0，窗内 0，末窗后 0）
- 总耗时 Top10：MegaMoe(132次,639867µs)、SparseAttnSharedkv(132次,114832µs)、aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3(720次,106518µs)、HcPre(264次,89619µs)、aclnnTransposeBatchMatMul_TransposeBatchMatMul_TransposeBatchMatMul(132次,67114µs)、Compressor(168次,58820µs)、aclnnMatmul_MatMulV3Common_MatMulV3(132次,54993µs)、_compute_slot_mapping_kernel(72次,49827µs)、HcPost(264次,40771µs)、aclnnScatterNdUpdateV2_ScatterNdUpdateV2AiCore_ScatterNdUpdateV2(360次,31201µs)
- ratio 值域：aic_mac_ratio∈[0,0.89](7845/8817)，aic_scalar_ratio∈[0,0.978](7845/8817)，aic_mte1_ratio∈[0,0.757](7845/8817)，aic_mte2_ratio∈[0,0.963](7845/8817)，aic_fixpipe_ratio∈[0,0.942](7845/8817)，aiv_vec_ratio∈[0,0.879](7845/8817)，aiv_scalar_ratio∈[0,0.997](7845/8817)，aiv_mte2_ratio∈[0,0.927](7845/8817)，aiv_mte3_ratio∈[0,0.792](7845/8817)

### dp0_pp1_tp0_dcp0_ep0_rank2_1680_20260825075348904_ascend_pt

- 并行配置：dp0 pp1 tp0 dcp0 ep0 rank2
- 行数：8529，解析 62ms，表头 46 列（映射 8，未映射：Device_id | Model ID | Task ID | OP State | Block Num | Mix Block Num | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=264，HcPost=264，Cast(GeScalar)=0，ArgMaxV2=0，ArgMax(子串全计)=0；未配对 pre=0，未配对 post=0
- 层窗数：264；窗耗时 µs：min=2778 max=7496 p50=5706
- HcPre 起点间隙 µs：p50=5769.3 p90=7150.8 p99=331901.5 max=451915.8
- 窗边界间隙(post结束→下窗pre) µs：p50=33.0 p90=42.3 p95=49.0 p99=326806.0 max=446784.8
- 最优 chunk 切分（cv=0.000，阈值=55.5µs）：各组窗口数：22,22,22,22,22,22,22,22,22,22,22,22
- Cast 落点：共 0（首窗前 0，窗内 0，末窗后 0）
- ArgMax 落点：共 0（首窗前 0，窗内 0，末窗后 0）
- 总耗时 Top10：MegaMoe(132次,651957µs)、SparseAttnSharedkv(132次,118360µs)、aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3(720次,104694µs)、HcPre(264次,88479µs)、aclnnTransposeBatchMatMul_TransposeBatchMatMul_TransposeBatchMatMul(132次,67004µs)、hcom_receive__044_3_1(1次,65337µs)、Compressor(192次,64047µs)、hcom_receive__044_0_1(1次,63625µs)、hcom_receive__044_11_1(1次,62658µs)、hcom_receive__044_5_1(1次,61974µs)
- ratio 值域：aic_mac_ratio∈[0,0.891](7557/8529)，aic_scalar_ratio∈[0,0.982](7557/8529)，aic_mte1_ratio∈[0,0.756](7557/8529)，aic_mte2_ratio∈[0,0.963](7557/8529)，aic_fixpipe_ratio∈[0,0.895](7557/8529)，aiv_vec_ratio∈[0,0.88](7557/8529)，aiv_scalar_ratio∈[0,0.997](7557/8529)，aiv_mte2_ratio∈[0,0.81](7557/8529)，aiv_mte3_ratio∈[0,0.786](7557/8529)

### dp0_pp1_tp1_dcp0_ep1_rank3_1693_20260825075348901_ascend_pt

- 并行配置：dp0 pp1 tp1 dcp0 ep1 rank3
- 行数：8529，解析 81ms，表头 46 列（映射 8，未映射：Device_id | Model ID | Task ID | OP State | Block Num | Mix Block Num | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=264，HcPost=264，Cast(GeScalar)=0，ArgMaxV2=0，ArgMax(子串全计)=0；未配对 pre=0，未配对 post=0
- 层窗数：264；窗耗时 µs：min=2785 max=7490 p50=5693
- HcPre 起点间隙 µs：p50=5741.5 p90=7136.8 p99=331911.8 max=451928.5
- 窗边界间隙(post结束→下窗pre) µs：p50=31.8 p90=41.8 p95=48.0 p99=326807.0 max=446792.0
- 最优 chunk 切分（cv=0.000，阈值=50.8µs）：各组窗口数：22,22,22,22,22,22,22,22,22,22,22,22
- Cast 落点：共 0（首窗前 0，窗内 0，末窗后 0）
- ArgMax 落点：共 0（首窗前 0，窗内 0，末窗后 0）
- 总耗时 Top10：MegaMoe(132次,651860µs)、SparseAttnSharedkv(132次,121339µs)、aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3(720次,104680µs)、HcPre(264次,88418µs)、aclnnTransposeBatchMatMul_TransposeBatchMatMul_TransposeBatchMatMul(132次,67135µs)、Compressor(192次,65149µs)、hcom_receive__529_0_1(1次,61738µs)、hcom_receive__529_3_1(1次,61497µs)、hcom_receive__529_11_1(1次,60475µs)、hcom_receive__529_5_1(1次,60401µs)
- ratio 值域：aic_mac_ratio∈[0,0.892](7557/8529)，aic_scalar_ratio∈[0,0.972](7557/8529)，aic_mte1_ratio∈[0,0.754](7557/8529)，aic_mte2_ratio∈[0,0.964](7557/8529)，aic_fixpipe_ratio∈[0,0.882](7557/8529)，aiv_vec_ratio∈[0,0.861](7557/8529)，aiv_scalar_ratio∈[0,0.997](7557/8529)，aiv_mte2_ratio∈[0,0.813](7557/8529)，aiv_mte3_ratio∈[0,0.826](7557/8529)

### dp0_pp2_tp0_dcp0_ep0_rank4_1696_20260825075348989_ascend_pt

- 并行配置：dp0 pp2 tp0 dcp0 ep0 rank4
- 行数：8745，解析 62ms，表头 46 列（映射 8，未映射：Device_id | Model ID | Task ID | OP State | Block Num | Mix Block Num | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=264，HcPost=264，Cast(GeScalar)=0，ArgMaxV2=0，ArgMax(子串全计)=0；未配对 pre=0，未配对 post=0
- 层窗数：264；窗耗时 µs：min=2775 max=10729 p50=5657
- HcPre 起点间隙 µs：p50=5713.5 p90=7080.3 p99=333077.8 max=438192.8
- 窗边界间隙(post结束→下窗pre) µs：p50=31.3 p90=47.8 p95=49.8 p99=328021.5 max=432827.3
- 最优 chunk 切分（cv=0.000，阈值=50.5µs）：各组窗口数：22,22,22,22,22,22,22,22,22,22,22,22
- Cast 落点：共 0（首窗前 0，窗内 0，末窗后 0）
- ArgMax 落点：共 0（首窗前 0，窗内 0，末窗后 0）
- 总耗时 Top10：MegaMoe(132次,621302µs)、SparseAttnSharedkv(132次,126292µs)、hcom_receive__375_3_1(1次,109148µs)、hcom_receive__375_11_1(1次,105856µs)、aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3(732次,105736µs)、hcom_receive__375_0_1(1次,105577µs)、hcom_receive__375_5_1(1次,105137µs)、HcPre(264次,89212µs)、Compressor(204次,70531µs)、hcom_receive__375_2_1(1次,68429µs)
- ratio 值域：aic_mac_ratio∈[0,0.895](7773/8745)，aic_scalar_ratio∈[0,0.981](7773/8745)，aic_mte1_ratio∈[0,0.753](7773/8745)，aic_mte2_ratio∈[0,0.964](7773/8745)，aic_fixpipe_ratio∈[0,0.897](7773/8745)，aiv_vec_ratio∈[0,0.867](7773/8745)，aiv_scalar_ratio∈[0,0.997](7773/8745)，aiv_mte2_ratio∈[0,0.829](7773/8745)，aiv_mte3_ratio∈[0,0.832](7773/8745)

### dp0_pp2_tp1_dcp0_ep1_rank5_1692_20260825075348984_ascend_pt

- 并行配置：dp0 pp2 tp1 dcp0 ep1 rank5
- 行数：8745，解析 66ms，表头 46 列（映射 8，未映射：Device_id | Model ID | Task ID | OP State | Block Num | Mix Block Num | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=264，HcPost=264，Cast(GeScalar)=0，ArgMaxV2=0，ArgMax(子串全计)=0；未配对 pre=0，未配对 post=0
- 层窗数：264；窗耗时 µs：min=2777 max=11072 p50=5655
- HcPre 起点间隙 µs：p50=5719.8 p90=7060.0 p99=333079.8 max=438188.0
- 窗边界间隙(post结束→下窗pre) µs：p50=31.5 p90=48.8 p95=50.3 p99=328027.0 max=432818.5
- 最优 chunk 切分（cv=0.000，阈值=53.0µs）：各组窗口数：22,22,22,22,22,22,22,22,22,22,22,22
- Cast 落点：共 0（首窗前 0，窗内 0，末窗后 0）
- ArgMax 落点：共 0（首窗前 0，窗内 0，末窗后 0）
- 总耗时 Top10：MegaMoe(132次,621535µs)、SparseAttnSharedkv(132次,130528µs)、aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3(732次,106045µs)、hcom_receive__535_11_1(1次,105504µs)、hcom_receive__535_3_1(1次,105086µs)、hcom_receive__535_0_1(1次,104748µs)、hcom_receive__535_5_1(1次,102782µs)、HcPre(264次,88902µs)、Compressor(204次,71849µs)、aclnnTransposeBatchMatMul_TransposeBatchMatMul_TransposeBatchMatMul(132次,66947µs)
- ratio 值域：aic_mac_ratio∈[0,0.897](7773/8745)，aic_scalar_ratio∈[0,0.965](7773/8745)，aic_mte1_ratio∈[0,0.752](7773/8745)，aic_mte2_ratio∈[0,0.961](7773/8745)，aic_fixpipe_ratio∈[0,0.874](7773/8745)，aiv_vec_ratio∈[0,0.88](7773/8745)，aiv_scalar_ratio∈[0,0.997](7773/8745)，aiv_mte2_ratio∈[0,0.823](7773/8745)，aiv_mte3_ratio∈[0,0.807](7773/8745)

### dp0_pp3_tp0_dcp0_ep0_rank6_1694_20260825075349237_ascend_pt

- 并行配置：dp0 pp3 tp0 dcp0 ep0 rank6
- 行数：14739，解析 110ms，表头 46 列（映射 8，未映射：Device_id | Model ID | Task ID | OP State | Block Num | Mix Block Num | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=312，HcPost=312，Cast(GeScalar)=12，ArgMaxV2=72，ArgMax(子串全计)=174；未配对 pre=0，未配对 post=0
- 层窗数：312；窗耗时 µs：min=365 max=7895 p50=5163
- HcPre 起点间隙 µs：p50=5618.0 p90=7467.8 p99=308781.3 max=447680.3
- 窗边界间隙(post结束→下窗pre) µs：p50=34.3 p90=131.8 p95=8174.8 p99=308142.0 max=447040.0
- 最优 chunk 切分（cv=0.000，阈值=8277.5µs）：各组窗口数：26,26,26,26,26,26,26,26,26,26,26,26
- Cast 落点：共 12（首窗前 0，窗内 0，末窗后 0）
- ArgMax 落点：共 174（首窗前 0，窗内 0，末窗后 15）
- 总耗时 Top10：MegaMoe(156次,622568µs)、hcom_receive__491_3_1(1次,140021µs)、hcom_receive__491_0_1(1次,139738µs)、hcom_receive__491_11_1(1次,139400µs)、hcom_receive__491_5_1(1次,134819µs)、SparseAttnSharedkv(156次,113436µs)、aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3(876次,102956µs)、hcom_receive__491_2_1(1次,87403µs)、HcPre(312次,83644µs)、aclnnMatmul_MatMulV3Common_MatMulV3(179次,65689µs)
- ratio 值域：aic_mac_ratio∈[0,0.903](13431/14739)，aic_scalar_ratio∈[0,0.984](13431/14739)，aic_mte1_ratio∈[0,0.76](13431/14739)，aic_mte2_ratio∈[0,0.991](13431/14739)，aic_fixpipe_ratio∈[0,0.9](13431/14739)，aiv_vec_ratio∈[0,0.867](13431/14739)，aiv_scalar_ratio∈[0,0.997](13431/14739)，aiv_mte2_ratio∈[0,0.946](13431/14739)，aiv_mte3_ratio∈[0,0.975](13431/14739)

### dp0_pp3_tp1_dcp0_ep1_rank7_1695_20260825075349236_ascend_pt

- 并行配置：dp0 pp3 tp1 dcp0 ep1 rank7
- 行数：14739，解析 96ms，表头 46 列（映射 8，未映射：Device_id | Model ID | Task ID | OP State | Block Num | Mix Block Num | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=312，HcPost=312，Cast(GeScalar)=12，ArgMaxV2=72，ArgMax(子串全计)=174；未配对 pre=0，未配对 post=0
- 层窗数：312；窗耗时 µs：min=364 max=8181 p50=5186
- HcPre 起点间隙 µs：p50=5591.5 p90=7478.0 p99=308776.8 max=447672.5
- 窗边界间隙(post结束→下窗pre) µs：p50=33.0 p90=127.8 p95=8180.0 p99=308140.8 max=447036.0
- 最优 chunk 切分（cv=0.000，阈值=8289.5µs）：各组窗口数：26,26,26,26,26,26,26,26,26,26,26,26
- Cast 落点：共 12（首窗前 0，窗内 0，末窗后 0）
- ArgMax 落点：共 174（首窗前 0，窗内 0，末窗后 15）
- 总耗时 Top10：MegaMoe(156次,619867µs)、hcom_receive__394_11_1(1次,140427µs)、hcom_receive__394_0_1(1次,140084µs)、hcom_receive__394_3_1(1次,136137µs)、hcom_receive__394_5_1(1次,134003µs)、SparseAttnSharedkv(156次,116850µs)、aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3(876次,103642µs)、hcom_receive__394_2_1(1次,83764µs)、HcPre(312次,83702µs)、aclnnMatmul_MatMulV3Common_MatMulV3(179次,65539µs)
- ratio 值域：aic_mac_ratio∈[0,0.901](13431/14739)，aic_scalar_ratio∈[0,0.966](13431/14739)，aic_mte1_ratio∈[0,0.757](13431/14739)，aic_mte2_ratio∈[0,0.991](13431/14739)，aic_fixpipe_ratio∈[0,0.882](13431/14739)，aiv_vec_ratio∈[0,0.869](13431/14739)，aiv_scalar_ratio∈[0,0.997](13431/14739)，aiv_mte2_ratio∈[0,0.944](13431/14739)，aiv_mte3_ratio∈[0,0.974](13431/14739)

## 样本组：C:\project\性能专项\Deepseek瓶颈分析\A2-P-3.5K_1.5K-cc192

命中 rank 目录数：5

### dp0_pp0_tp0_dcp0_ep0_rank0_2937_20260826070431292_ascend_pt

- 并行配置：dp0 pp0 tp0 dcp0 ep0 rank0
- 行数：111，解析 1ms，表头 46 列（映射 8，未映射：Device_id | Model ID | Task ID | OP State | Block Num | Mix Block Num | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=0，HcPost=0，Cast(GeScalar)=0，ArgMaxV2=0，ArgMax(子串全计)=0；未配对 pre=0，未配对 post=0
- 无 HcPre/HcPost 层窗（旧工具链或无标记形态）
- 总耗时 Top10：AivKernel(16次,14505µs)、aiv_all_gather_bfloat16_t(3次,5100µs)、hcom_alltoall__503_1_1(1次,3335µs)、aiv_all_to_all_vc_bfloat16_t(1次,3327µs)、hcom_alltoall__503_10_1(1次,3309µs)、hccl_batchPut__002_2_1(1次,2924µs)、hccl_batchPut__408_0_1(1次,2886µs)、hccl_batchPut__002_4_1(1次,2633µs)、hccl_batchPut__547_1_1(1次,2631µs)、hccl_batchPut__408_2_1(1次,2595µs)
- ratio 值域：aic_mac_ratio∈[0,0.862](72/111)，aic_scalar_ratio∈[0,0.961](72/111)，aic_mte1_ratio∈[0,0.67](72/111)，aic_mte2_ratio∈[0,0.935](72/111)，aic_fixpipe_ratio∈[0,0.934](72/111)，aiv_vec_ratio∈[0,0.849](72/111)，aiv_scalar_ratio∈[0,0.758](72/111)，aiv_mte2_ratio∈[0,0.96](72/111)，aiv_mte3_ratio∈[0,0.782](72/111)

### dp0_pp0_tp1_dcp0_ep1_rank1_2941_20260826070431292_ascend_pt

- 并行配置：dp0 pp0 tp1 dcp0 ep1 rank1
- 行数：105，解析 1ms，表头 46 列（映射 8，未映射：Device_id | Model ID | Task ID | OP State | Block Num | Mix Block Num | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=0，HcPost=0，Cast(GeScalar)=0，ArgMaxV2=0，ArgMax(子串全计)=0；未配对 pre=0，未配对 post=0
- 无 HcPre/HcPost 层窗（旧工具链或无标记形态）
- 总耗时 Top10：AivKernel(13次,14319µs)、aiv_all_gather_bfloat16_t(3次,5090µs)、hcom_alltoall__503_1_1(1次,3309µs)、hcom_alltoall__503_7_1(1次,3309µs)、hccl_batchPut__280_1_1(1次,2927µs)、hccl_batchPut__280_2_1(1次,2845µs)、hccl_batchPut__880_4_1(1次,2539µs)、hccl_batchPut__220_5_1(1次,2134µs)、hccl_batchPut__220_0_1(1次,1937µs)、hccl_batchPut__220_4_1(1次,1854µs)
- ratio 值域：aic_mac_ratio∈[0,0.78](73/105)，aic_scalar_ratio∈[0,0.971](73/105)，aic_mte1_ratio∈[0,0.484](73/105)，aic_mte2_ratio∈[0,0.944](73/105)，aic_fixpipe_ratio∈[0,0.942](73/105)，aiv_vec_ratio∈[0,0.847](73/105)，aiv_scalar_ratio∈[0,0.74](73/105)，aiv_mte2_ratio∈[0,0.96](73/105)，aiv_mte3_ratio∈[0,0.674](73/105)

### dp0_pp1_tp0_dcp0_ep0_rank2_2940_20260826070431487_ascend_pt

- 并行配置：dp0 pp1 tp0 dcp0 ep0 rank2
- 行数：607，解析 9ms，表头 46 列（映射 8，未映射：Device_id | Model ID | Task ID | OP State | Block Num | Mix Block Num | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=0，HcPost=0，Cast(GeScalar)=0，ArgMaxV2=0，ArgMax(子串全计)=0；未配对 pre=0，未配对 post=0
- 无 HcPre/HcPost 层窗（旧工具链或无标记形态）
- 总耗时 Top10：AivKernel(56次,58371µs)、aiv_all_to_all_vc_bfloat16_t(7次,23462µs)、aiv_reduce_scatter_bfloat16_t(15次,16695µs)、hccl_batchPut__661_4_1(1次,11224µs)、hccl_batchPut__455_6_1(1次,11182µs)、GroupedMatmulSwigluQuant_2d40d3cceaa71c6a5dee680a6edfb0f0_1(7次,11155µs)、hccl_batchPut__455_8_1(1次,9745µs)、aiv_all_gather_bfloat16_t(7次,8453µs)、GroupedMatmul_b9ca047e4205cc387cd7ee5c1b2ba7a0_34697052674(9次,6877µs)、HcPre_c12a9d608e5abdbd1728e849208025ff_0(17次,6384µs)
- ratio 值域：aic_mac_ratio∈[0,0.856](509/607)，aic_scalar_ratio∈[0,0.957](509/607)，aic_mte1_ratio∈[0,0.731](509/607)，aic_mte2_ratio∈[0,0.954](509/607)，aic_fixpipe_ratio∈[0,0.868](509/607)，aiv_vec_ratio∈[0,0.861](509/607)，aiv_scalar_ratio∈[0,0.756](509/607)，aiv_mte2_ratio∈[0,0.966](509/607)，aiv_mte3_ratio∈[0,0.801](509/607)

### dp0_pp1_tp1_dcp0_ep1_rank3_2942_20260826070431487_ascend_pt

- 并行配置：dp0 pp1 tp1 dcp0 ep1 rank3
- 行数：369，解析 2ms，表头 46 列（映射 8，未映射：Device_id | Model ID | Task ID | OP State | Block Num | Mix Block Num | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=0，HcPost=1，Cast(GeScalar)=0，ArgMaxV2=0，ArgMax(子串全计)=0；未配对 pre=0，未配对 post=1
- 无 HcPre/HcPost 层窗（旧工具链或无标记形态）
- 总耗时 Top10：AivKernel(112次,113795µs)、hccl_batchPut__111_6_1(1次,9365µs)、hccl_batchPut__451_5_1(1次,9016µs)、hcom_send__782_0_1(1次,5110µs)、hccl_batchPut__602_3_1(1次,3818µs)、hccl_batchPut__602_0_1(1次,3776µs)、aiv_all_to_all_vc_bfloat16_t(1次,3682µs)、hcom_alltoall__097_98_1(1次,3680µs)、hcom_alltoall__097_14_1(1次,3669µs)、hcom_alltoall__097_84_1(1次,3667µs)
- ratio 值域：aic_mac_ratio∈[0,0.855](225/369)，aic_scalar_ratio∈[0,0.959](225/369)，aic_mte1_ratio∈[0,0.722](225/369)，aic_mte2_ratio∈[0,0.955](225/369)，aic_fixpipe_ratio∈[0,0.877](225/369)，aiv_vec_ratio∈[0,0.857](225/369)，aiv_scalar_ratio∈[0,0.737](225/369)，aiv_mte2_ratio∈[0,0.963](225/369)，aiv_mte3_ratio∈[0,0.833](225/369)

### dp0_pp2_tp0_dcp0_ep0_rank4_2943_20260826070431691_ascend_pt

- 并行配置：dp0 pp2 tp0 dcp0 ep0 rank4
- 行数：911，解析 4ms，表头 46 列（映射 8，未映射：Device_id | Model ID | Task ID | OP State | Block Num | Mix Block Num | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=0，HcPost=1，Cast(GeScalar)=0，ArgMaxV2=0，ArgMax(子串全计)=0；未配对 pre=0，未配对 post=1
- 无 HcPre/HcPost 层窗（旧工具链或无标记形态）
- 总耗时 Top10：AivKernel(103次,91701µs)、aiv_all_to_all_vc_bfloat16_t(8次,26501µs)、GroupedMatmulSwigluQuant_2d40d3cceaa71c6a5dee680a6edfb0f0_1(11次,22255µs)、aiv_reduce_scatter_bfloat16_t(20次,18240µs)、aiv_all_gather_bfloat16_t(13次,15679µs)、GroupedMatmul_b9ca047e4205cc387cd7ee5c1b2ba7a0_34697052674(11次,10612µs)、hccl_batchPut__886_4_1(1次,10322µs)、HcPre_c12a9d608e5abdbd1728e849208025ff_0(18次,6803µs)、QuantBatchMatmulV3_ND_NZ_int8_int8_bf16_high_performance_84(11次,6053µs)、hccl_batchPut__680_7_1(1次,5188µs)
- ratio 值域：aic_mac_ratio∈[0,0.863](763/911)，aic_scalar_ratio∈[0,0.968](763/911)，aic_mte1_ratio∈[0,0.742](763/911)，aic_mte2_ratio∈[0,0.962](763/911)，aic_fixpipe_ratio∈[0,0.883](763/911)，aiv_vec_ratio∈[0,0.863](763/911)，aiv_scalar_ratio∈[0,0.938](763/911)，aiv_mte2_ratio∈[0,0.974](763/911)，aiv_mte3_ratio∈[0,0.775](763/911)

## 样本组：C:\project\性能分析\prof_0728

命中 rank 目录数：1

### p-perf-huawei-05_110439_20250728062428118_ascend_pt

- 并行配置：（非标准命名）
- 行数：11460，解析 68ms，表头 46 列（映射 8，未映射：Step Id | Model ID | Task ID | OP State | Block Dim | Mix Block Dim | HF32 Eligible | Input Data Types | Input Formats | Output Shapes | Output Data Types | Output Formats | Context ID | aicore_time(us) | aic_total_cycles | aic_mac_time(us) | aic_mac_ratio | aic_scalar_time(us) | aic_scalar_ratio | aic_mte1_time(us) | aic_mte1_ratio | aic_mte2_time(us) | aic_mte2_ratio | aic_fixpipe_time(us) | aic_fixpipe_ratio | aic_icache_miss_rate | aiv_time(us) | aiv_total_cycles | aiv_vec_time(us) | aiv_vec_ratio | aiv_scalar_time(us) | aiv_scalar_ratio | aiv_mte2_time(us) | aiv_mte2_ratio | aiv_mte3_time(us) | aiv_mte3_ratio | aiv_icache_miss_rate | cube_utilization(%)）
- 标记：HcPre=0，HcPost=0，Cast(GeScalar)=0，ArgMaxV2=0，ArgMax(子串全计)=0；未配对 pre=0，未配对 post=0
- 无 HcPre/HcPost 层窗（旧工具链或无标记形态）
- 总耗时 Top10：aclnnInplaceCopy_ViewCopyAiCore_ViewCopy(20次,27743µs)、aclnnEmbedding_GatherV2WithImplModeAiCore_GatherV2(10次,18994µs)、aclnnInplaceMul_ViewCopyAiCore_ViewCopy(12次,16679µs)、aclnnAdd_AddAiCore_Add(70次,13280µs)、aclnnInplaceMuls_ViewCopyAiCore_ViewCopy(8次,11096µs)、MatMulV2_137_to_v3(3次,10832µs)、MatMulV2_26(3次,10813µs)、MatMulV2_89(3次,10807µs)、MatMulV2_5(3次,10802µs)、MatMulV2_131(3次,10800µs)
- ratio 值域：aic_mac_ratio∈[0,0.994](11446/11460)，aic_scalar_ratio∈[0,0.353](11446/11460)，aic_mte1_ratio∈[0,0.694](11446/11460)，aic_mte2_ratio∈[0,0.998](11446/11460)，aic_fixpipe_ratio∈[0,0.931](11446/11460)，aiv_vec_ratio∈[0,0.749](11446/11460)，aiv_scalar_ratio∈[0,0.974](11446/11460)，aiv_mte2_ratio∈[0,0.995](11446/11460)，aiv_mte3_ratio∈[0,0.983](11446/11460)
- 缺失辅助 CSV：task_time.csv

## 结论与建议

以下结论已依据 cc192（8 rank × 4 pp 级）全部 rank 数据核实，用于定稿 `js/models.js` 的 `PA_SEMANTICS.splitProfile` 与 `seg.js` 的层语义。

### 1. 层标记与「层窗=半层」语义（决定性）

对 pp0（rank0）与 pp3（rank6）逐窗 body 检查（_bodycheck.js 分析，2026-09-03）：

- 每个 HcPre→HcPost 窗包裹**一个半层**：奇数窗（1,3,5,…）为**注意力半层**（SparseAttnSharedkv、
  aclnnQuantMatmulWeightNz、TransposeBatchMatMul、Compressor、hcom_alltoall 等），偶数窗为 **MoE 半层**
  （MegaMoe 4.8–7.4ms、DequantSwigluQuant、MoeGatingTopKHash、allgather/alltoall/reduce_scatter AicpuKernel 等），
  严格交替；pp0/pp1/pp2/pp3 每个 stage 的每个 chunk 均以注意力窗起始。
- 用户需求中的结构单元（SWA+MoE / C4A+MoE）即一对窗 = 模型 1 层。**「模型层」= 注意力窗 + MoE 窗
  = 2 个 HcPre 窗**；层耗时（需求口径）= 该层 MoE 窗的 HcPost(Start+Dur) − 该层注意力窗的 HcPre(Start)。
- pp0/pp1/pp2 每 stage 每个 chunk 22 窗 = 11 层；pp3 每个 chunk 20 大窗 = 10 层 + 6 短窗。
- **层区间连续假设下跨 pp 重建**：pp0→1-11 层、pp1→12-22、pp2→23-33、pp3→34-43；
  Flash 块边界 [0,2,22,43] 与 pp1 末层 22 / pp2 首层 23 天然吻合（C4A 两段的分界恰为 pp1/pp2 分界）。
  Σ各 pp 级每个 chunk 层数 = 11+11+11+10 = **43 ✓ 与 DeepSeek-V4-Flash 精确匹配**。

### 2. pp3 的 6 短窗 = 采样/投机解码段（非模型层）

- pp3 每个 chunk 26 窗实为 **12 ×（20 层窗 + 6 短窗）**：短窗 ~0.37–0.70ms（大窗 3.6–8.0ms，比值 >5×），
  但仍是完整的注意力+MoE 交替对（3 对），体量极小 = 每 chunk 尾部的采样与投机解码（MTP/EAGLE 类草稿步，
  只出现在末级 pp3）。
- ArgMax（pp3 共 174，其中 ArgMaxV2 精确名 72）全部落在采样段前后：每 chunk 层段结束后 ~3 个 +
  短窗段结束后 10–15 个，绝不落在层窗内（Cast/ArgMax 落点统计：窗内 0）。
- Cast（`GeScalar_CastAiCore_Cast`，pp3 上为 `aclnnGeScalar_CastAiCore_Cast`，共 12 = 每 chunk 1 个，
  恰在每 chunk 首个层窗前）→ 主模型起始定位可靠；只存在于 pp0/pp3（前/后处理锚点在无 Cast 的 pp1/pp2 缺失，
  以「无主模型标记」降级并提示）。

### 3. chunk切分阈值（定稿）

- 层窗边界间隙（前一 HcPost 结束 → 后一 HcPre 起点）三峰清晰：
  窗内 p50≈32µs / p95≈49µs；pp3 的 20→6 采样段间隙 ≈8.3ms；chunk 间 p99≈310–335ms。
- **定稿阈值 T = max(p90×K1, p50 + K2)，K1=2.5、K2=100（µs）**：
  pp0-2：p50≈32、p90≈42 → T≈132µs；pp3：p50≈34、p90≈132 → T≈330µs。均正确把每个 chunk 切成一个 chunk
  （pp3 切成 24 chunk = 12×(20 chunk + 6 采样 chunk)，与 probe 原 8.3ms 阈值 12×26 语义等价，后者便于
  跨 stage 逐 chunk 对齐，前者便于 chunk 内分类——seg.js 采用**两遍分段**：大间隙切 chunk，再在 chunk 内
  以短窗阈值区分层窗/采样窗）。
- 结果规整度：cv=0.000（12 组同窗数），无任何 stage 出现 chunk 间窗口数漂移。

### 4. 窗内短窗分类阈值（定稿）

- chunk 内窗耗时 < 该 chunk 众数窗耗时 × 0.3 → 判定为「采样/投机解码窗」（短窗 0.37–0.70ms vs 大窗 ≥3.6ms，
  实际比值 >5×，0.3 余量充足）。短窗不计入模型层数；其后的 ArgMax 聚簇作为「投机推理尾段」标注。

### 5. 模型匹配规则（定稿）

- 整模型单文件：一个 chunk 的「层窗对数」== 模型层数 → exact（Flash 43 / Pro 61）。若一个 chunk 恰为
  model.layers 个 HcPre 窗（单窗=整层形态，尚无样本），按单窗/层渲染，二者均以层数为准。
- 分卡 run：各 stage 的**chunk**按序号 k 跨卡对齐（stage 文件内剔除采样 chunk 后，各 stage chunk 数应相等），
  对每 k 求 Σ_s(该 stage chunk k 的层窗对数)；Σ==43/61 → exact 重建全局层序（连续切分假设，界面上注明）；
  恒定但不等 → unknown（实测 N 层）；随 k 漂移 → weak，逐卡视图并显著提示。
- A2 组与 prof_0728 无裸 `HcPre`/`HcPost`（A2 为 `HcPre_<hash>_0` 哈希后缀形态；prof_0728 完全无标记）→
  **层标记匹配必须容忍前缀**（`Name === 'HcPre' || Name.startsWith('HcPre_')`），并保留无标记退化视图。

### 6. ratio 显示域与缺失

- 10 个 ratio 列全部落在 [0, 1]（cc192 实测 max ≤0.997、A2 ≤0.974、prof_0728 ≤0.998）→ **0–100% 显示**，
  存储保留原值；聚合用时长加权平均。
- 通信类 kernel（hcom_*/AicpuKernel）util 列多为 N/A（cc192 8847 行中 7845/8817 有值），加权分母按有值行计，
  全缺显 '—'。

### 7. 已知边界（实现注意）

- A2 pp0 卡（111 行纯通信、无层标记）→ 该 stage chunk 数=0，Σ 校验失败 → run 级弱化提示，UI 显示该卡
  为「仅通信卡」并跳过其层重建，不阻断其余 stage。
- A2 各 rank 层窗数（pp1:17、pp2:18 等）与 cc192 不同 → 窗口数/chunk 不可跨样本硬编码，一律按上述
  数据驱动规则即时判定。
- 主模型语义（Cast 起始、ArgMax 结束、前/后处理、投机计数）按需求 3.1 只用于**整模型单文件**形态；
  分卡 run 形态以「chunk 尾段 + ArgMax 聚簇」呈现，不套用逐 ArgMax 投机计数（pp3 每 chunk 10–18 个
  ArgMax 不符合该口径）。
