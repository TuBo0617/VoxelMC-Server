// VMC-style server mod example.
// 参考客户端 VMC 的模组思路：manifest + entry + 生命周期钩子。
export default {
  id: 'voxelmc-example',
  onLoad(api) {
    api.log('info', 'example mod onLoad');
  },
  onEnable(api) {
    api.registerCommand('voxelhello', '示例模组命令', (_api, player, args) => {
      api.sendChat(player, '§b[Example] 你好，' + player.name + '！参数：' + (args.join(' ') || '无'));
    });
  },
  onPlayerJoin(api, player) {
    api.sendChat(player, '§7[Example] 你已进入 VoxelMC 自研核心。');
  },
  onTick() {}
};
