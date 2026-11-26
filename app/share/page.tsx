import { StandaloneCapture } from "../../components/standalone-capture";

export const metadata = { title: "Momentum · Capture" };

export default function SharePage() {
  return <StandaloneCapture sharedFromAndroid />;
}
