module NunuiGateway
  # Programs that were told to stop. They have to be asked for their exit
  # status once they have ended, or they would stay as zombies.
  class Ending
    def initialize
      @pids = []
    end

    def stop(pid)
      Sys.kill(pid)
      @pids << pid
    end

    # Forgets those that have ended. true when none is left.
    def reap
      i = 0
      while i < @pids.size
        if Sys.exited?(@pids[i])
          @pids.delete_at(i)
        else
          i += 1
        end
      end
      @pids.empty?
    end

    # Until all have ended, for at most a second.
    def wait
      tries = 0
      while !reap && tries < 100
        Sys.poll([], 10)
        tries += 1
      end
    end
  end
end
