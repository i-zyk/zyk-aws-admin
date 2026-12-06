import { common } from '@kit.AbilityKit';
import { GitSpaceApi, GITSPACE_ORIGIN } from '../model/GitSpaceApi';
import { DeveloperProfile, DeveloperRecord, LookupProfile, SearchItem, User } from '../model/Models';

const GREEN = '#166548';
const INK = '#142A21';
const MUTED = '#51685D';
const BACKGROUND = '#F4F8F5';
const SURFACE = '#FFFFFF';
const BORDER = '#D7E4DB';
const DANGER = '#A61C2D';

enum AppPanel {
  SavedDevelopers,
  Discover,
  DeveloperDetails,
  MyAccount,
}

@Entry
@Component
struct Index {
  private api: GitSpaceApi = new GitSpaceApi();
  private listQuery: string = '';
  private searchQuery: string = '';
  private profileBack: AppPanel = AppPanel.SavedDevelopers;
  @State private initialized: boolean = false;
  @State private busy: boolean = false;
  @State private error: string = '';
  @State private user: User | null = null;
  @State private screen: AppPanel = AppPanel.SavedDevelopers;
  @State private signingUp: boolean = false;
  @State private name: string = '';
  @State private email: string = '';
  @State private password: string = '';
  @State private listInput: string = '';
  @State private listPage: number = 1;
  @State private listHasNext: boolean = false;
  @State private records: DeveloperRecord[] = [];
  @State private searchInput: string = '';
  @State private searchPage: number = 0;
  @State private searchHasNext: boolean = false;
  @State private results: SearchItem[] = [];
  @State private record: DeveloperRecord | null = null;
  @State private developer: LookupProfile | null = null;
  @State private remark: string = '';
  @State private tags: string = '';
  @State private confirmingRemove: boolean = false;
  @State private confirmingDeletion: boolean = false;
  @State private currentPassword: string = '';

  aboutToAppear(): void {
    this.restoreSession();
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    this.error = '';
    try {
      await action();
    } catch (error) {
      if (this.user && !this.api.hasSession()) {
        this.resetAccount();
      }
      this.error = (error as Error).message || '操作失败，请重试。';
    } finally {
      this.busy = false;
    }
  }

  private async restoreSession(): Promise<void> {
    await this.run(async () => {
      this.user = await this.api.restore();
      this.initialized = true;
      if (this.user) {
        await this.loadList(1);
      }
    });
  }

  private async authenticate(): Promise<void> {
    const name = this.name.trim();
    if (!this.email.trim() || this.password.length < 8 || (this.signingUp && name.length < 2)) {
      this.error = '请填写邮箱和至少 8 位密码。注册时姓名至少 2 个字符。';
      return;
    }
    await this.run(async () => {
      this.user = await this.api.authenticate(
        this.email.trim(), this.password, this.signingUp ? name : undefined
      );
      this.password = '';
      await this.loadList(1);
    });
  }

  private resetAccount(): void {
    this.user = null;
    this.screen = AppPanel.SavedDevelopers;
    this.signingUp = false;
    this.records = [];
    this.results = [];
    this.record = null;
    this.developer = null;
    this.remark = '';
    this.tags = '';
    this.listInput = '';
    this.listQuery = '';
    this.listPage = 1;
    this.listHasNext = false;
    this.searchInput = '';
    this.searchQuery = '';
    this.searchPage = 0;
    this.searchHasNext = false;
    this.password = '';
    this.currentPassword = '';
    this.confirmingDeletion = false;
    this.confirmingRemove = false;
  }

  private async loadList(page: number): Promise<void> {
    const list = await this.api.list(page, this.listQuery);
    this.records = list.items;
    this.listPage = list.page;
    this.listHasNext = list.total > list.page * list.pageSize;
  }

  private async search(page: number): Promise<void> {
    const query = page === 1 ? this.searchInput.trim() : this.searchQuery;
    if (!query) {
      this.error = '请输入开发者关键词。';
      return;
    }
    await this.run(async () => {
      const response = await this.api.search(page, query);
      this.searchQuery = query;
      this.results = response.items;
      this.searchPage = response.page;
      this.searchHasNext = response.hasMore;
    });
  }

  private setRecord(record: DeveloperRecord): void {
    this.record = record;
    this.remark = record.remark ?? '';
    this.tags = record.tags.join('，');
    this.confirmingRemove = false;
  }

  private async showRecord(id: number, back: AppPanel): Promise<void> {
    await this.run(async () => {
      this.setRecord(await this.api.record(id));
      this.developer = null;
      this.profileBack = back;
      this.screen = AppPanel.DeveloperDetails;
    });
  }

  private async showDeveloper(login: string): Promise<void> {
    await this.run(async () => {
      this.developer = await this.api.lookup(login);
      this.record = null;
      this.profileBack = AppPanel.Discover;
      this.screen = AppPanel.DeveloperDetails;
    });
  }

  private async saveDeveloper(login: string): Promise<void> {
    await this.run(async () => {
      this.setRecord(await this.api.save(login));
      this.developer = null;
      await this.loadList(1);
    });
  }

  private async saveDetails(id: number): Promise<void> {
    const values = this.tags.split(/[,，]/).map((tag: string) => tag.trim()).filter((tag: string) => tag.length > 0);
    await this.run(async () => {
      this.setRecord(await this.api.edit(id, this.remark, values));
      await this.loadList(this.listPage);
    });
  }

  private async removeDeveloper(id: number): Promise<void> {
    await this.run(async () => {
      await this.api.remove(id);
      this.record = null;
      this.confirmingRemove = false;
      this.screen = AppPanel.SavedDevelopers;
      await this.loadList(1);
    });
  }

  private navigate(screen: AppPanel): void {
    this.error = '';
    this.confirmingDeletion = false;
    this.currentPassword = '';
    this.screen = screen;
    if (screen === AppPanel.SavedDevelopers) {
      this.run(() => this.loadList(this.listPage));
    }
  }

  private openPage(path: string): void {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    context.openLink(GITSPACE_ORIGIN + path, { appLinkingOnly: false }).catch(() => {
      this.error = '无法打开网页，请检查设备的默认浏览器。';
    });
  }

  @Builder
  loginView() {
    Column({ space: 14 }) {
      Text(this.signingUp ? '创建 GitSpace 账号' : '登录 GitSpace')
        .fontWeight(FontWeight.Bold)
        .fontSize(30)
        .fontColor(INK)
      if (this.signingUp) {
        TextInput({ placeholder: '姓名', text: this.name })
          .maxLength(100)
          .onChange((value: string) => { this.name = value; })
      }
      TextInput({ placeholder: '邮箱', text: this.email })
        .type(InputType.Email)
        .onChange((value: string) => { this.email = value; })
      TextInput({ placeholder: '密码', text: this.password })
        .type(InputType.Password)
        .maxLength(128)
        .onChange((value: string) => { this.password = value; })
      Button(this.signingUp ? '注册' : '登录')
        .width('100%')
        .backgroundColor(GREEN)
        .enabled(!this.busy)
        .onClick(() => { this.authenticate(); })
      Button(this.signingUp ? '已有账号，返回登录' : '注册新账号').buttonStyle(ButtonStyleMode.TEXTUAL)
        .fontColor(GREEN)
        .enabled(!this.busy)
        .onClick(() => {
          this.signingUp = !this.signingUp;
          this.password = '';
          this.error = '';
        })
      Button('隐私政策').buttonStyle(ButtonStyleMode.TEXTUAL)
        .fontColor(GREEN)
        .onClick(() => { this.openPage('/privacy'); })
    }.width('100%').alignItems(HorizontalAlign.Start).padding(20)
      .backgroundColor(SURFACE).borderRadius(20)
  }

  @Builder
  listView() {
    Column({ space: 12 }) {
      Text('个人名单').fontSize(26).fontWeight(FontWeight.Bold).fontColor(INK)
      Row({ space: 8 }) {
        TextInput({ placeholder: '搜索姓名、用户名或备注', text: this.listInput })
          .layoutWeight(1)
          .maxLength(100)
          .onChange((value: string) => { this.listInput = value; })
        Button('筛选').backgroundColor(GREEN).enabled(!this.busy).onClick(() => {
          this.listQuery = this.listInput.trim();
          this.run(() => this.loadList(1));
        })
      }.width('100%')
      if (this.records.length === 0 && !this.busy) {
        Text(this.listQuery ? '没有符合条件的开发者。' : '名单为空，可在「发现」中收藏开发者。')
          .fontSize(15).fontColor(MUTED).padding({ top: 12, bottom: 12 })
      }
      ForEach(this.records, (record: DeveloperRecord) => {
        Button(record.name ? `${record.name} · @${record.login}` : `@${record.login}`,
          { type: ButtonType.Normal })
          .width('100%').height(52).borderRadius(12).fontColor(INK).backgroundColor(SURFACE)
          .enabled(!this.busy)
          .onClick(() => { this.showRecord(record.id, AppPanel.SavedDevelopers); })
      }, (record: DeveloperRecord) => record.id.toString())
      this.pagination(this.listPage, this.listHasNext, (page: number) => {
        this.run(() => this.loadList(page));
      })
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  searchView() {
    Column({ space: 12 }) {
      Text('发现开发者').fontSize(26).fontWeight(FontWeight.Bold).fontColor(INK)
      Row({ space: 8 }) {
        TextInput({ placeholder: 'GitHub 用户名或关键词', text: this.searchInput })
          .layoutWeight(1).maxLength(100)
          .onChange((value: string) => { this.searchInput = value; })
        Button('搜索').backgroundColor(GREEN).enabled(!this.busy)
          .onClick(() => { this.search(1); })
      }.width('100%')
      if (this.searchPage > 0 && this.results.length === 0 && !this.busy) {
        Text('没有找到匹配的开发者。').fontColor(MUTED).fontSize(15)
      }
      ForEach(this.results, (item: SearchItem) => {
        Button(`@${item.login}`, { type: ButtonType.Normal })
          .width('100%').height(52).borderRadius(12).fontColor(INK).backgroundColor(SURFACE)
          .enabled(!this.busy)
          .onClick(() => { this.showDeveloper(item.login); })
      }, (item: SearchItem) => item.githubId.toString())
      this.pagination(this.searchPage, this.searchHasNext, (page: number) => { this.search(page); })
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  pagination(page: number, hasNext: boolean, goToPage: (page: number) => void) {
    if (page > 1 || hasNext) {
      Row({ space: 10 }) {
        Button('上一页').buttonStyle(ButtonStyleMode.TEXTUAL).fontColor(GREEN)
          .enabled(page > 1 && !this.busy).onClick(() => { goToPage(page - 1); })
        Text(`第 ${page} 页`).fontColor(MUTED)
        Button('下一页').buttonStyle(ButtonStyleMode.TEXTUAL).fontColor(GREEN)
          .enabled(hasNext && !this.busy).onClick(() => { goToPage(page + 1); })
      }
    }
  }

  @Builder
  profileSummary(profile: DeveloperProfile) {
    Row({ space: 14 }) {
      Image(profile.avatarUrl).width(54).height(54).borderRadius(27)
      Column({ space: 4 }) {
        Text(profile.name ?? profile.login).fontSize(22).fontWeight(FontWeight.Bold).fontColor(INK)
        Text(`@${profile.login}`).fontSize(15).fontColor(MUTED)
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%')
    if (profile.bio) {
      Text(profile.bio).fontSize(15).fontColor(INK)
    }
    Text(`${profile.followers} 位粉丝 · ${profile.publicRepos} 个仓库`)
      .fontSize(14).fontColor(MUTED)
  }

  @Builder
  recordDetails(record: DeveloperRecord) {
    this.profileSummary(record)
    Text('备注').fontColor(INK).fontWeight(FontWeight.Medium)
    TextArea({ placeholder: '添加备注', text: this.remark }).maxLength(500)
      .onChange((value: string) => { this.remark = value; })
    Text('标签').fontColor(INK).fontWeight(FontWeight.Medium)
    TextInput({ placeholder: '用逗号分隔标签', text: this.tags }).maxLength(210)
      .onChange((value: string) => { this.tags = value; })
    Row({ space: 8 }) {
      Button('保存备注和标签').backgroundColor(GREEN).enabled(!this.busy)
        .onClick(() => { this.saveDetails(record.id); })
      Button('同步资料').buttonStyle(ButtonStyleMode.TEXTUAL).fontColor(GREEN).enabled(!this.busy)
        .onClick(() => {
          this.run(async () => {
            const updated = await this.api.sync(record.id);
            this.record = updated;
            await this.loadList(this.listPage);
          });
        })
    }.width('100%')
    if (this.confirmingRemove) {
      Text('确认从个人名单移除这位开发者？').fontColor(DANGER)
      Row({ space: 8 }) {
        Button('确认移除').backgroundColor(DANGER).enabled(!this.busy)
          .onClick(() => { this.removeDeveloper(record.id); })
        Button('取消').buttonStyle(ButtonStyleMode.TEXTUAL).enabled(!this.busy)
          .onClick(() => { this.confirmingRemove = false; })
      }
    } else {
      Button('从名单移除').buttonStyle(ButtonStyleMode.TEXTUAL).fontColor(DANGER).enabled(!this.busy)
        .onClick(() => { this.confirmingRemove = true; })
    }
  }

  @Builder
  lookupDetails(profile: LookupProfile) {
    this.profileSummary(profile)
    if (profile.savedId !== null) {
      Button('查看已收藏记录').backgroundColor(GREEN).enabled(!this.busy)
        .onClick(() => {
          const savedId = profile.savedId;
          if (savedId !== null) {
            this.showRecord(savedId, AppPanel.Discover);
          }
        })
    } else {
      Button('加入个人名单').backgroundColor(GREEN).enabled(!this.busy)
        .onClick(() => { this.saveDeveloper(profile.login); })
    }
  }

  @Builder
  profileView() {
    Column({ space: 12 }) {
      Button('返回').buttonStyle(ButtonStyleMode.TEXTUAL).fontColor(GREEN).enabled(!this.busy)
        .onClick(() => { this.navigate(this.profileBack); })
      if (this.record) {
        this.recordDetails(this.record)
      } else if (this.developer) {
        this.lookupDetails(this.developer)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  accountView(user: User) {
    Column({ space: 12 }) {
      Text('我的账号').fontSize(26).fontWeight(FontWeight.Bold).fontColor(INK)
      Text(user.name).fontSize(18).fontColor(INK)
      Text(user.email).fontSize(15).fontColor(MUTED)
      Button('隐私政策').buttonStyle(ButtonStyleMode.TEXTUAL).fontColor(GREEN)
        .onClick(() => { this.openPage('/privacy'); })
      Button('退出登录').buttonStyle(ButtonStyleMode.TEXTUAL).fontColor(GREEN).enabled(!this.busy)
        .onClick(() => {
          this.run(async () => {
            await this.api.signOut();
            this.resetAccount();
          });
        })
      if (this.confirmingDeletion) {
        Text('注销将永久删除账号、登录凭据和个人名单。').fontColor(DANGER)
        TextInput({ placeholder: '输入当前密码', text: this.currentPassword })
          .type(InputType.Password).maxLength(128)
          .onChange((value: string) => { this.currentPassword = value; })
        Row({ space: 8 }) {
          Button('确认永久注销').backgroundColor(DANGER)
            .enabled(this.currentPassword.length > 0 && !this.busy)
            .onClick(() => {
              this.run(async () => {
                await this.api.deleteAccount(user.id, this.currentPassword);
                this.resetAccount();
              });
            })
          Button('取消').buttonStyle(ButtonStyleMode.TEXTUAL).enabled(!this.busy)
            .onClick(() => {
              this.confirmingDeletion = false;
              this.currentPassword = '';
            })
        }
      } else {
        Button('注销账号').buttonStyle(ButtonStyleMode.TEXTUAL).fontColor(DANGER).enabled(!this.busy)
          .onClick(() => { this.confirmingDeletion = true; })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  tab(label: string, target: AppPanel) {
    Button(label, { type: ButtonType.Normal })
      .layoutWeight(1).height(48)
      .fontColor(this.screen === target ? GREEN : MUTED)
      .backgroundColor(this.screen === target ? '#E3F0E7' : SURFACE)
      .enabled(!this.busy)
      .onClick(() => { this.navigate(target); })
  }

  build() {
    Column() {
      Row() {
        Text('GitSpace').fontColor(GREEN).fontSize(22).fontWeight(FontWeight.Bold)
      }.width('100%').padding({ left: 20, right: 20, top: 12, bottom: 12 })
      Scroll() {
        Column({ space: 14 }) {
          if (this.error) {
            Text(this.error).width('100%').padding(12).backgroundColor('#FCECEF')
              .borderRadius(10).fontColor(DANGER)
          }
          if (!this.initialized) {
            if (this.busy) {
              Text('正在恢复登录状态…').fontColor(MUTED)
            } else {
              Button('重试').backgroundColor(GREEN).onClick(() => { this.restoreSession(); })
            }
          } else if (!this.user) {
            this.loginView()
          } else if (this.screen === AppPanel.SavedDevelopers) {
            this.listView()
          } else if (this.screen === AppPanel.Discover) {
            this.searchView()
          } else if (this.screen === AppPanel.DeveloperDetails) {
            this.profileView()
          } else {
            this.accountView(this.user)
          }
          if (this.busy && this.initialized) {
            Text('处理中…').fontColor(MUTED).fontSize(14)
          }
        }.width('100%').constraintSize({ maxWidth: 640 }).padding({ left: 20, right: 20, bottom: 24 })
      }.width('100%').layoutWeight(1).align(Alignment.Top)
      if (this.user) {
        Row() {
          this.tab('名单', AppPanel.SavedDevelopers)
          this.tab('发现', AppPanel.Discover)
          this.tab('我的', AppPanel.MyAccount)
        }.width('100%').border({ width: { top: 1 }, color: BORDER })
      }
    }.width('100%').height('100%').backgroundColor(BACKGROUND)
  }
}
