module NunuiGateway
  # Finds the AtomS3U. udev names a serial port after the device's strings and
  # the USB interface: the console is interface 0 and Ethernet is interface 2.
  module Ports
    BY_ID = "/dev/serial/by-id"
    DEVICE = "usb-nunui_nunui-gateway_"

    # The tests give another, so that they never reach an AtomS3U that is there.
    def self.directory
      ENV["NUNUI_GATEWAY_BY_ID"] || BY_ID
    end

    # [console, ethernet] of the first AtomS3U, or nil.
    def self.find(dir = directory)
      names = Sys.entries(dir).sort
      i = 0
      while i < names.size
        name = names[i]
        i += 1
        next unless name.start_with?(DEVICE) && name.end_with?("-if00")
        ethernet = name[0, name.size - 2] + "02"
        return ["#{dir}/#{name}", "#{dir}/#{ethernet}"] if names.include?(ethernet)
      end
      nil
    end
  end
end
