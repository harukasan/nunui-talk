idf_component_register(
  SRCS "main.c"
  REQUIRES picoruby-esp32 esp_driver_gpio esp_driver_i2c
  INCLUDE_DIRS ""
)

littlefs_create_partition_image(storage ../storage FLASH_IN_PROJECT)
