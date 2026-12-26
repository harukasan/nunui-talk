idf_component_register(
  SRCS "main.c"
  REQUIRES picoruby-esp32 nunui-gateway
  INCLUDE_DIRS ""
)

littlefs_create_partition_image(storage ../storage FLASH_IN_PROJECT)
