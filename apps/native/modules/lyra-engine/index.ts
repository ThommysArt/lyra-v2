import { requireNativeModule } from "expo";
export default requireNativeModule("LyraEngine") as {
	receiveFolderAsync():Promise<string>;
 chooseReceiveFolderAsync():Promise<string>;
 resetReceiveFolderAsync():Promise<string>;
 startScreenAsync(target: string): Promise<void>;
 stopScreenAsync(sessionId: string): Promise<void>;
 screenStatusAsync(): Promise<string>;
 requestPermissionsAsync(): Promise<{ granted: boolean }>;
	startAsync(): Promise<void>;
	stopAsync(): Promise<void>;
	commandAsync(command: string): Promise<string>;
	sendUriAsync(peerId: string, uri: string, name: string): Promise<string>;
	takeSharedFilesAsync(): Promise<string>;
	exportAsync(id: string): Promise<string>;
};
