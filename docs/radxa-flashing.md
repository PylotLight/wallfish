# Radxa ZERO 3W flashing and recovery

Applies to the Wallfish ZERO 3W with RK3566 and 32 GB eMMC. The stock
baseline is Radxa Debian 11 Bullseye XFCE b6, kernel `5.10.160-26-rk356x`.
The [recovery record](research-log.md#emmc-recovery-2026-12-23) describes
the successful USB restore.

## Before writing anything

- **Test on microSD first** when a reader is available. Keep the working
  eMMC intact until the new OS boots, accepts a login and survives a cold
  restart. Check the root device on each boot. Boot order can vary.
- **Prepare recovery on the host.** Keep a verified stock image, the
  standalone RK356x USB loader, a working `rkdeveloptool` and these notes
  outside temporary directories. Confirm a data cable and the OTG port
  work. For a direct eMMC install, test Maskrom detection first.
- **Back up anything needed after a wipe** to separate, protected storage.
  Include application data, network settings and authorized public keys.
  Check that the backup is readable. Keep passwords, private keys and
  images with embedded credentials out of Git and logs.
- **Plan first login.** Check the image's first-boot requirements. Set up
  Wi-Fi and SSH using the distribution's supported method, or have a
  working console available. A new OS may have no ADB, USB networking or
  saved Wi-Fi. An old IP address going silent does not diagnose boot failure.
- **Verify the exact image and destination.** Check the board variant,
  image size, release and publisher checksum for the specified file
  (compressed or raw). Decompress before using `rkdeveloptool`. Record
  any local customization and hash the final image separately.
- **Stop if the target is ambiguous.** Identify disks by capacity, model
  and mount points. On Linux use `findmnt -n -o SOURCE /` and
  `lsblk -o NAME,SIZE,MODEL,TYPE,MOUNTPOINT`. Never assume a particular
  `mmcblk` number. Never write a raw image over the running system's disk.
  Boot separate media or use USB recovery. Confirm the intended overwrite
  is authorized for that specific disk and image.

## USB restore to eMMC

1. Power off, remove the microSD and disconnect other Rockchip targets.
   Hold MASKROM while connecting the USB 2.0 OTG/power port to the Mac,
   then release. Keep power and USB stable through the write.
2. Run `rkdeveloptool ld`. Expect one Rockchip `2207:350a` device.
   If macOS sees it but the tool cannot, check from a regular Terminal
   before diagnosing hardware failure.
3. From fresh Maskrom run `rkdeveloptool db <standalone-loader.bin>`
   using the [Radxa RK356x SPL loader used for this board](https://dl.radxa.com/rock3/images/loader/rk356x_spl_loader_ddr1056_v1.12.109_no_check_todly.bin).
   The RKNS boot region inside a disk image is unsuitable for `db`.
   Leave the tool's validation intact.
4. After `db` succeeds, wait for USB to reconnect. On this Mac the device
   appeared as RockChip `USB-MSC` while `ld` still said `Maskrom`.
   Run `rkdeveloptool rfi` and require the expected storage before writing.
   This unit reported Samsung, 61,079,552 sectors (29,824 MiB).
   Stop on missing, unexpected or changing flash information.
5. For an authorized full-disk restore, `rkdeveloptool wl 0 <verified.img>`
   overwrites the partition table and OS. Keep the cable connected until
   the command exits. Stop on any write error. Avoid separate erases and
   changes to eMMC boot partitions during a normal restore.

## Verify before declaring success

- Compare readback with the source where supported. Investigate mismatches
  before retrying. On this loader the first 32 MiB matched exactly and
  every later byte read as `0xCC`. [Rockchip documents restricted reads](https://github.com/rockchip-linux/rkdeveloptool/issues/43#issuecomment-555310780).
  That pattern leaves the rest unverified. Do not treat other differences
  as expected or automatically reflash.
- Once I/O has finished, boot normally with MASKROM released and microSD
  removed for the eMMC test. Stock Debian exposed Radxa OTG Utils
  (`1d6b:0104`). USB enumeration alone does not confirm the OS.
- On stock Debian, run the following from the host. For other images use
  the same shell checks over SSH or a console.

  ```sh
  adb -d shell 'grep PRETTY_NAME /etc/os-release; uname -r; findmnt -n -o SOURCE /; df -h /'
  ```

- Confirm the expected OS, kernel, root disk and expanded filesystem.
  Test Wi-Fi and SSH after a cold boot if required. Change default
  credentials before exposing the board to a network. Record the image,
  loader, verification limits and boot results without secrets.
